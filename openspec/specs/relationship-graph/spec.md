# relationship-graph Specification

## Purpose
Shows planners when the confirmed roster runs thin over a week, and how many people are qualified for each workstation, so that coverage gaps and thin backup become visible at a glance. (The page was a network of employees, capabilities, workstations and shifts, named Relationships and later Ontology; it is now the Week clock.)

## Requirements

### Requirement: Week clock
The page SHALL draw one calendar week (Monday 00:00 to Sunday 24:00) as one turn with one ring per available workstation, and SHALL mark each stretch as below the minimum, minimum met, more than needed or no shift. What a workstation needs SHALL follow the staffing rule of the open-shift gaps: `min_employees` for each shift it runs that day, none while it is closed; on a weekday with a demand curve the curve SHALL replace it. On-call duties from home SHALL NOT count. A surplus on one shift SHALL NOT hide a gap on another.

#### Scenario: Gap
- **WHEN** ICU needs two people on the Late shift on Thursday and one is planned
- **THEN** Thursday 14:00–22:00 on the ICU ring is marked as below the minimum, with 1 of 2 people

#### Scenario: Night before the week
- **WHEN** a night shift starts on the Sunday before the shown week
- **THEN** Monday's first hours show who is planned on it

#### Scenario: Many workstations
- **WHEN** more than eight workstations are available
- **THEN** eight rings are shown at a time, the ones with the most missing hours first

### Requirement: From a gap to the Schedule
Selecting a stretch SHALL show the people planned and needed, and SHALL link to the Schedule by workstation in the week the shift starts in. The page SHALL list the times of day with the most missing hours and SHALL offer the figures as a table. It SHALL NOT change any data.

#### Scenario: Open in the Schedule
- **WHEN** a planner selects a gap and follows the link
- **THEN** the Schedule opens in the workstation lens, narrowed to that workstation, in the week the shift starts in

### Requirement: Backup depth
The page SHALL show, per available workstation, everyone who holds all its required capabilities (or a higher level of the same skill group) through the end of the shown week, and how many people at their usual hours the week's need comes to. It SHALL tell apart people qualified only there from those qualified elsewhere too.

#### Scenario: Lapsing capability
- **WHEN** Anna's "Intensive Care" lapses on Thursday of the shown week
- **THEN** she is not counted for a workstation that requires it

### Requirement: Access
Only planners and admins SHALL see the page. A viewer SHALL neither be offered it in the menu nor reach it by address.

#### Scenario: Viewer types the address
- **WHEN** a viewer opens `/ontology`
- **THEN** the overview is shown

### Requirement: Former address
`/relationships` SHALL lead to `/ontology`.

#### Scenario: Old bookmark
- **WHEN** a planner opens `/relationships`
- **THEN** the week clock is shown
