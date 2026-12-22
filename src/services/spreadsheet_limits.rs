//! Bounds on an uploaded spreadsheet, checked before it is parsed into memory.
//!
//! The upload's size says little: every format compresses or repeats, and the
//! reader allocates a full rectangle from the first to the last used cell. So
//! a file is opened here, by what it actually is, only if its unpacked size,
//! that rectangle and its text stay within what a roster import can need.

use std::io::{Cursor, Read};

use calamine::{Reader, Sheets, Xls, XlsOptions, Xlsb, Xlsx};
use quick_xml::events::{BytesStart, Event};

use crate::errors::AppError;

/// All entries of a zipped workbook together, unpacked.
const MAX_UNPACKED_BYTES: u64 = 20 * 1024 * 1024;
/// Rows × columns from the first to the last used cell.
const MAX_CELLS: u64 = 200_000;
/// Text of all cells together; one long string can fill many cells.
const MAX_TEXT_BYTES: u64 = 5 * 1024 * 1024;
/// The legacy format is read whole when opened, so only its cell count can be
/// bounded; it gets a lower one.
const MAX_XLS_CELLS: usize = 20_000;

type Workbook<'a> = Sheets<Cursor<&'a [u8]>>;

fn unreadable() -> AppError {
    AppError::Validation("Uploaded file is not a readable spreadsheet (.xlsx, .xls, .xlsb or .ods)".into())
}

fn too_large() -> AppError {
    AppError::Validation(
        "The spreadsheet is too large to import: remove unused sheets, rows, columns and formatting, or split the file"
            .into(),
    )
}

/// Opens `bytes`, refusing a workbook whose contents would be out of bounds.
/// [`check_sheet`] has to pass before a sheet of it is read.
pub fn open(bytes: &[u8]) -> Result<Workbook<'_>, AppError> {
    let cursor = Cursor::new(bytes);
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
        let mut options = XlsOptions::default();
        options.max_cells = MAX_XLS_CELLS;
        return Xls::new_with_options(cursor, options).map(Sheets::Xls).map_err(|e| match e {
            calamine::XlsError::CellLimitExceeded { .. } => too_large(),
            _ => unreadable(),
        });
    }

    let mut archive = zip::ZipArchive::new(cursor.clone()).map_err(|_| unreadable())?;
    let mut names = Vec::new();
    let mut left = MAX_UNPACKED_BYTES;
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|_| unreadable())?;
        names.push(entry.name().map_err(|_| unreadable())?.to_ascii_lowercase());
        // Counted while unpacking: the sizes in the zip's headers are claims.
        let read = std::io::copy(&mut entry.take(left + 1), &mut std::io::sink()).map_err(|_| unreadable())?;
        left = left.checked_sub(read).ok_or_else(too_large)?;
    }
    let has = |name: &str| names.iter().any(|n| n == name);

    if has("xl/workbook.xml") {
        Xlsx::new(cursor).map(Sheets::Xlsx).map_err(|_| unreadable())
    } else if has("xl/workbook.bin") {
        Xlsb::new(cursor).map(Sheets::Xlsb).map_err(|_| unreadable())
    } else if has("content.xml") {
        // The ODS reader builds every sheet when it opens the file.
        check_ods(&mut archive)?;
        calamine::Ods::new(cursor).map(Sheets::Ods).map_err(|_| unreadable())
    } else {
        Err(unreadable())
    }
}

/// The rectangle and text a sheet would take, added up cell by cell.
#[derive(Default)]
struct Extent {
    rows: Option<(u64, u64)>,
    columns: Option<(u64, u64)>,
    text: u64,
}

impl Extent {
    fn add(&mut self, rows: (u64, u64), columns: (u64, u64), text: u64) -> Result<(), AppError> {
        let grow = |span: &mut Option<(u64, u64)>, (first, last): (u64, u64)| {
            let (a, b) = span.map_or((first, last), |(a, b)| (a.min(first), b.max(last)));
            *span = Some((a, b));
            b - a + 1
        };
        let height = grow(&mut self.rows, rows);
        let width = grow(&mut self.columns, columns);
        self.text = self.text.saturating_add(text);
        if height.saturating_mul(width) > MAX_CELLS || self.text > MAX_TEXT_BYTES {
            return Err(too_large());
        }
        Ok(())
    }
}

/// Streams the sheet `name` of an `.xlsx` or `.xlsb` workbook before it is read
/// as a whole. The other formats were checked by [`open`].
pub fn check_sheet(workbook: &mut Workbook<'_>, name: &str) -> Result<(), AppError> {
    let mut extent = Extent::default();
    macro_rules! scan {
        ($book:expr) => {{
            let mut cells = $book.worksheet_cells_reader(name).map_err(|_| unreadable())?;
            while let Some(cell) = cells.next_cell().map_err(|_| unreadable())? {
                let value = calamine::Data::from(cell.get_value().clone());
                if value == calamine::Data::Empty {
                    continue;
                }
                let (row, column) = cell.get_position();
                let text = match &value {
                    calamine::Data::String(s) => s.len() as u64,
                    _ => 0,
                };
                extent.add((row.into(), row.into()), (column.into(), column.into()), text)?;
            }
        }};
    }
    match workbook {
        Sheets::Xlsx(book) => scan!(book),
        Sheets::Xlsb(book) => scan!(book),
        _ => {}
    }
    Ok(())
}

/// The value of the attribute `key`, as a count.
fn repeats(element: &BytesStart<'_>, key: &str) -> Result<u64, AppError> {
    for attribute in element.attributes() {
        let attribute = attribute.map_err(|_| unreadable())?;
        if attribute.key.as_ref() == key {
            return attribute.value.parse().map_err(|_| unreadable());
        }
    }
    Ok(1)
}

/// What the cells of `content.xml` expand to: a cell, or a row of cells, may
/// say "and this a million times".
fn check_ods<R: Read + std::io::Seek>(archive: &mut zip::ZipArchive<R>) -> Result<(), AppError> {
    let entry = archive.by_name("content.xml").map_err(|_| unreadable())?;
    let mut reader = quick_xml::Reader::from_reader(std::io::BufReader::new(entry));
    let mut buf = Vec::new();

    // Sheets share the limits: all of them are held at once.
    let mut cells: u64 = 0;
    let mut text: u64 = 0;
    let mut extent = Extent::default();
    let (mut row, mut column, mut row_repeats) = (0u64, 0u64, 1u64);
    // The open cell: how often it repeats and the bytes of its contents.
    let mut cell: Option<(u64, u64, bool)> = None;

    loop {
        let event = reader.read_event_into(&mut buf).map_err(|_| unreadable())?;
        let (element, empty) = match &event {
            Event::Start(e) => (Some(e), false),
            Event::Empty(e) => (Some(e), true),
            _ => (None, false),
        };
        if let Some(element) = element {
            match element.name().as_ref() {
                "table:table" => {
                    cells += extent.area();
                    text += extent.text;
                    extent = Extent::default();
                    row = 0;
                }
                "table:table-row" => {
                    row_repeats = repeats(element, "table:number-rows-repeated")?.clamp(1, 1 << 24);
                    column = 0;
                    if empty {
                        row += row_repeats;
                    }
                }
                "table:table-cell" | "table:covered-table-cell" => {
                    let times = repeats(element, "table:number-columns-repeated")?.clamp(1, 1 << 24);
                    let mut bytes = 0;
                    let mut filled = false;
                    for attribute in element.attributes() {
                        let attribute = attribute.map_err(|_| unreadable())?;
                        let key: &str = attribute.key.as_ref();
                        if key == "office:value-type" || key == "table:formula" || key.ends_with("-value") {
                            filled = true;
                            bytes += attribute.value.len() as u64;
                        }
                    }
                    if !empty {
                        cell = Some((times, bytes, filled));
                    } else {
                        if filled {
                            extent.add((row, row + row_repeats - 1), (column, column + times - 1), bytes.saturating_mul(times).saturating_mul(row_repeats))?;
                        }
                        column += times;
                    }
                }
                name => {
                    if let Some((_, bytes, filled)) = cell.as_mut() {
                        *filled = true;
                        // `<text:s text:c="n"/>` stands for n spaces.
                        if name == "text:s" {
                            *bytes += repeats(element, "text:c")?.min(32_767);
                        }
                    }
                }
            }
        }
        match &event {
            Event::Text(t) => {
                if let Some((_, bytes, filled)) = cell.as_mut() {
                    *bytes += t.len() as u64;
                    *filled = *filled || !t.as_ref().trim().is_empty();
                }
            }
            Event::End(e) => match e.name().as_ref() {
                "table:table-cell" | "table:covered-table-cell" => {
                    if let Some((times, bytes, filled)) = cell.take() {
                        if filled {
                            extent.add((row, row + row_repeats - 1), (column, column + times - 1), bytes.saturating_mul(times).saturating_mul(row_repeats))?;
                        }
                        column += times;
                    }
                }
                "table:table-row" => row += row_repeats,
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
        if cells + extent.area() > MAX_CELLS || text + extent.text > MAX_TEXT_BYTES {
            return Err(too_large());
        }
        buf.clear();
    }
    Ok(())
}

impl Extent {
    fn area(&self) -> u64 {
        match (self.rows, self.columns) {
            (Some((a, b)), Some((c, d))) => (b - a + 1) * (d - c + 1),
            _ => 0,
        }
    }
}
