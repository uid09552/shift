*** Settings ***
Documentation       Reports › Week clock shows when the confirmed roster runs thin,
...                 and how many people are qualified for each workstation. It is for
...                 planners and admins: a viewer is neither offered it nor shown it.
...                 Its address, /ontology, dates from the page it replaced.
...
...                 Each test signs in as a different account, so the suite opens a
...                 fresh browser context per test rather than sharing a session.

Resource            ../../resources/common.resource
Resource            ../../resources/login.resource
Resource            ../../resources/pages/ontology_page.resource

Suite Setup         Open Application
Suite Teardown      Close Application
Test Teardown       Log Out

Force Tags          reports    ontology


*** Test Cases ***
Admin Opens The Week Clock From The Sidebar
    [Documentation]    The Reports group lists the page, and the entry leads to a
    ...                drawn dial with its legend and the backup depth below.
    [Tags]    smoke
    Log In As    admin
    Week Clock Entry Should Be Offered
    Click    ${NAV_ONTOLOGY}
    Wait For Condition    Url    contains    /ontology    timeout=${TIMEOUT}
    Clock Should Be Drawn
    Element Should Be Visible    ${BACKUP_DEPTH}

Selecting A Stretch Leads To The Schedule
    Log In As    admin
    Open Week Clock
    Clock Should Be Drawn
    Select Any Stretch
    Click    ${CLOCK_OPEN}
    Wait For Condition    Url    contains    /kalender    timeout=${TIMEOUT}

Stepping A Week Changes The Address
    Log In As    admin
    Open Week Clock
    Clock Should Be Drawn
    Click    ${NEXT_WEEK}
    Wait For Condition    Url    contains    week=    timeout=${TIMEOUT}
    Clock Should Be Drawn

Viewer Is Not Offered The Week Clock
    Log In As    viewer
    Week Clock Entry Should Be Hidden

Viewer Opening The Week Clock Directly Lands On The Overview
    [Documentation]    The route can still be typed in; the guard sends a viewer
    ...                to the overview instead of showing the page.
    Log In As    viewer
    Open Page    ${APP_PATH}ontology
    Wait For Condition    Url    not contains    /ontology    timeout=${TIMEOUT}
    Element Should Not Exist    ${ONTOLOGY_PAGE}

Old Relationships Address Leads To The Week Clock
    [Documentation]    Links and bookmarks to the first address still open the page.
    Log In As    admin
    Open Page    ${APP_PATH}relationships
    Wait For Condition    Url    contains    /ontology    timeout=${TIMEOUT}
    Element Should Be Visible    ${ONTOLOGY_PAGE}
