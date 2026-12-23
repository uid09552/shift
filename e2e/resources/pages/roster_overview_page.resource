*** Settings ***
Documentation       Page object for the weekly roster (the page at /, the first screen
...                 after signing in): workstations, their shifts and the people on
...                 them as a tree. Every locator is a `data-testid`
...                 (ui/src/app/pages/dashboard/roster-overview).

Resource            ../common.resource


*** Variables ***
${ROSTER_OVERVIEW_PAGE}         [data-testid="roster-overview-page"]
${ROSTER_OVERVIEW_ANSWERED}     ${ROSTER_OVERVIEW_PAGE} >> css=[data-testid="roster-tree"], [data-testid="empty-state"]
${ROSTER_OVERVIEW_ERROR}        ${ROSTER_OVERVIEW_PAGE} >> css=[data-testid="load-error"]
${ROSTER_OVERVIEW_SHOW}         [data-testid="roster-filter-show"]


*** Keywords ***
Open Roster Overview Page
    Open Page    ${APP_PATH}
    Element Should Be Visible    ${ROSTER_OVERVIEW_PAGE}

Roster Overview Should Have Loaded
    [Documentation]    The tree, or the empty state of an organization without
    ...                workstations, but not a load error.
    Element Should Be Visible    ${ROSTER_OVERVIEW_ANSWERED} >> nth=0
    Element Should Not Exist    ${ROSTER_OVERVIEW_ERROR}

Roster Overview Should Name Gaps
    Element Should Be Visible    ${ROSTER_OVERVIEW_SHOW}

Roster Overview Should Not Name Gaps
    Element Should Not Exist    ${ROSTER_OVERVIEW_SHOW}

Open First Roster Link
    [Documentation]    Follows the first link of a kind (station, shift or person) and
    ...                checks which page opens. Skipped when the roster has none.
    [Arguments]    ${kind}    ${path}
    Roster Overview Should Have Loaded
    ${links}=    Set Variable    ${ROSTER_OVERVIEW_PAGE} >> css=[data-testid^="roster-link-${kind}-"]
    ${count}=    Get Element Count    ${links}
    Skip If    ${count} == 0    This week's roster shows no ${kind}.
    Click    ${links} >> nth=0
    Wait For Condition    Url    contains    ${path}    timeout=${TIMEOUT}
