## ADDED Requirements

### Requirement: Explain an assignment
The system SHALL let a planner or admin ask why an employee is planned on a day of a proposal.

#### Scenario: Needed for the minimum
- **WHEN** the workstation would be below its minimum without the employee
- **THEN** the explanation says so with the headcount and the minimum

### Requirement: Explain an unfulfilled wish
The system SHALL say whether a wish is ruled out by the rules, blocked by the rest of the plan, or allowed but not granted.

#### Scenario: Rest time
- **WHEN** the wished shift would leave too little rest after another planned shift
- **THEN** the wish is reported as blocked, with the rest hours

### Requirement: Only derived reasons
The system SHALL NOT claim why the solver chose between allowed options.

#### Scenario: Nothing forbids the wish
- **WHEN** no rule stands against the wished shift
- **THEN** the explanation says staffing and balance can outweigh a wish

### Requirement: No protected-group disclosure
The system SHALL report every labor-law reason without statute, limit or protected group.

#### Scenario: Minor and night shift
- **WHEN** a minor wished for a night shift under the labor-law profile
- **THEN** the only reason is that labor law does not allow it
