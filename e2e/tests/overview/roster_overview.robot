*** Settings ***
Documentation       The weekly roster, the first screen after signing in. What is
...                 planned depends on the environment's data, so only that it
...                 loads, and what a role is shown, is asserted.

Resource            ../../resources/common.resource
Resource            ../../resources/login.resource
Resource            ../../resources/pages/roster_overview_page.resource

Suite Setup         Open Application
Suite Teardown      Close Application
Test Teardown       Log Out

Force Tags          overview


*** Test Cases ***
Admin Lands On The Weekly Roster
    [Tags]    smoke
    Log In As    admin
    Open Roster Overview Page
    Roster Overview Should Have Loaded
    Roster Overview Should Name Gaps

Viewer Sees The Roster Without Gaps
    [Tags]    roles
    Log In As    viewer
    Open Roster Overview Page
    Roster Overview Should Have Loaded
    Roster Overview Should Not Name Gaps

A Workstation Opens The Schedule By Workstation
    [Tags]    navigation
    Log In As    admin
    Open Roster Overview Page
    Open First Roster Link    station    kalender?group=workstation

A Shift Opens The Schedule By Shift
    [Tags]    navigation
    Log In As    admin
    Open Roster Overview Page
    Open First Roster Link    shift    kalender?group=shift

A Person Opens Their Calendar
    [Tags]    navigation
    Log In As    admin
    Open Roster Overview Page
    Open First Roster Link    person    employee-calendar?employeeId=
