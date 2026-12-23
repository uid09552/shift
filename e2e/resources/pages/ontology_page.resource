*** Settings ***
Documentation       Page object for Reports › Week clock: the dial, its details, the
...                 backup depth, and the sidebar entry that leads there.

Resource            ../common.resource


*** Variables ***
${NAV_ONTOLOGY}         css=app-sidebar a[href$="/ontology"]
${ONTOLOGY_PAGE}        [data-testid="ontology-page"]
${WEEK_CLOCK}           [data-testid="week-clock"]
${CLOCK_LEGEND}         [data-testid="clock-legend"]
${CLOCK_OPEN}           [data-testid="clock-open"]
${BACKUP_DEPTH}         [data-testid="backup-depth"]
${NEXT_WEEK}            [data-testid="calendar-nav-next"]
# One <path> per stretch; `data-state` is short, met, over or none.
${ANY_STRETCH}          css=[data-testid="week-clock"] path[data-state] >> nth=0


*** Keywords ***
Open Week Clock
    Open Page    ${APP_PATH}ontology
    Element Should Be Visible    ${ONTOLOGY_PAGE}

Week Clock Entry Should Be Offered
    Element Should Be Visible    ${NAV_ONTOLOGY}

Week Clock Entry Should Be Hidden
    [Documentation]    `plannerOnly` entries are dropped from the menu, not disabled.
    Element Should Not Exist    ${NAV_ONTOLOGY}

Clock Should Be Drawn
    [Documentation]    At least one stretch is in the dial and the legend explains it.
    Wait For Elements State    ${ANY_STRETCH}    attached    ${TIMEOUT}
    Element Should Be Visible    ${WEEK_CLOCK}
    Element Should Be Visible    ${CLOCK_LEGEND}

Select Any Stretch
    Click    ${ANY_STRETCH}
    Element Should Be Visible    ${CLOCK_OPEN}
