//! Request checks shared by the services: the limits the database columns have,
//! so a too-long or out-of-range value answers 400 with a reason instead of
//! reaching Postgres and coming back as a 500 "Database error".

use crate::errors::AppError;

/// At most `max` characters (not bytes: names have umlauts).
pub fn max_chars(field: &str, value: &str, max: usize) -> Result<(), AppError> {
    if value.chars().count() > max {
        return Err(AppError::Validation(format!("'{field}' has at most {max} characters")));
    }
    Ok(())
}

/// A plain address check: no spaces, one `@`, something either side, a dot in the domain.
pub fn email(value: &str) -> Result<(), AppError> {
    max_chars("email", value, 255)?;
    let ok = !value.chars().any(char::is_whitespace)
        && value.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty()
                && !domain.contains('@')
                && domain.contains('.')
                && !domain.starts_with('.')
                && !domain.ends_with('.')
        });
    if !ok {
        return Err(AppError::Validation("'email' is not a valid e-mail address".into()));
    }
    Ok(())
}

/// A workstation's priority: the three the planner knows.
pub fn priority(value: &str) -> Result<(), AppError> {
    if !matches!(value, "low" | "medium" | "high") {
        return Err(AppError::Validation("'priority' must be 'low', 'medium' or 'high'".into()));
    }
    Ok(())
}

/// A JSON integer that must fit an `i16` within `min..=max`; never wraps.
pub fn small_int(field: &str, value: i64, min: i16, max: i16) -> Result<i16, AppError> {
    i16::try_from(value)
        .ok()
        .filter(|v| (min..=max).contains(v))
        .ok_or_else(|| AppError::Validation(format!("'{field}' must be between {min} and {max}")))
}

/// A JSON integer that must fit an `i32`; never wraps.
pub fn int32(field: &str, value: i64) -> Result<i32, AppError> {
    i32::try_from(value).map_err(|_| AppError::Validation(format!("'{field}' is out of range")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn length_counts_characters_not_bytes() {
        assert!(max_chars("name", &"ä".repeat(100), 100).is_ok());
        assert!(max_chars("name", &"ä".repeat(101), 100).is_err());
    }

    #[test]
    fn email_shapes() {
        assert!(email("anna@klinik.de").is_ok());
        for bad in ["notanemail", "a@b", "@b.de", "a b@c.de", "a@@b.de", "a@.de", "a@b."] {
            assert!(email(bad).is_err(), "{bad}");
        }
        assert!(email(&format!("{}@b.de", "a".repeat(260))).is_err());
    }

    #[test]
    fn priority_is_one_of_three() {
        assert!(priority("high").is_ok());
        assert!(priority("urgent").is_err());
        assert!(priority("").is_err());
    }

    #[test]
    fn integers_never_wrap() {
        assert_eq!(small_int("level", 3, 1, 100).unwrap(), 3);
        assert!(small_int("level", 65537, 1, 100).is_err());
        assert!(small_int("level", 0, 1, 100).is_err());
        assert!(small_int("min_employees", 70000, 0, 1000).is_err());
        assert!(int32("order", i64::from(i32::MAX) + 1).is_err());
    }
}
