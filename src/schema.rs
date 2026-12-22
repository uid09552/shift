diesel::table! {
    capabilities (id) {
        id -> Uuid,
        name -> Varchar,
        tenant_id -> Varchar,
        level -> Int2,
        skill_group -> Nullable<Varchar>,
    }
}

diesel::table! {
    employee_available_shifts (employee_id, shift_id) {
        employee_id -> Uuid,
        shift_id -> Uuid,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    employee_capabilities (employee_id, capability_id) {
        employee_id -> Uuid,
        capability_id -> Uuid,
        tenant_id -> Varchar,
        valid_until -> Nullable<Date>,
    }
}

diesel::table! {
    employees (id) {
        id -> Uuid,
        name -> Varchar,
        email -> Varchar,
        tenant_id -> Varchar,
        weekly_working_hours -> Nullable<Float8>,
    }
}

diesel::table! {
    shifts (id) {
        id -> Uuid,
        name -> Varchar,
        short_name -> Varchar,
        color -> Varchar,
        order -> Int4,
        tenant_id -> Varchar,
        break_minutes -> Int2,
        duty_type -> Varchar,
    }
}

diesel::table! {
    shift_weekday_times (id) {
        id -> Uuid,
        shift_id -> Uuid,
        weekday -> Int2,
        start_time -> Time,
        end_time -> Time,
        min_employees -> Int2,
        max_employees -> Nullable<Int2>,
        free_days_after_shift -> Int2,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    workstations (id) {
        id -> Uuid,
        name -> Varchar,
        available -> Bool,
        active_shift_ids -> Array<Uuid>,
        priority -> Varchar,
        min_employees -> Int2,
        max_employees -> Nullable<Int2>,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    workstation_unavailabilities (id) {
        id -> Uuid,
        workstation_id -> Uuid,
        unavailable_from -> Date,
        unavailable_to -> Date,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    workstation_required_capabilities (workstation_id, capability_id) {
        workstation_id -> Uuid,
        capability_id -> Uuid,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    unavailabilities (id) {
        id -> Uuid,
        employee_id -> Uuid,
        unavailable_date -> Date,
        shift_id -> Nullable<Uuid>,
        tenant_id -> Varchar,
        is_soft_preference -> Bool,
    }
}

diesel::table! {
    shift_wishes (id) {
        id -> Uuid,
        employee_id -> Uuid,
        shift_id -> Uuid,
        wish_date -> Date,
        tenant_id -> Varchar,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    employee_shift_assignments (id) {
        id -> Uuid,
        employee_id -> Uuid,
        shift_id -> Nullable<Uuid>,
        date -> Date,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    confirmed_shift_plans (id) {
        id -> Uuid,
        employee_id -> Uuid,
        shift_id -> Nullable<Uuid>,
        workstation_id -> Nullable<Uuid>,
        date -> Date,
        is_present -> Bool,
        absence_type -> Nullable<Varchar>,
        creation_type -> Varchar,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    optimized_shift_results (id) {
        id -> Uuid,
        result -> Jsonb,
        creation_date -> Timestamptz,
        tenant_id -> Varchar,
    }
}

diesel::table! {
    planning_tasks (id) {
        id -> Uuid,
        status -> Varchar,
        payload -> Jsonb,
        result_id -> Nullable<Uuid>,
        error_message -> Nullable<Text>,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
        tenant_id -> Varchar,
        source -> Varchar,
    }
}

diesel::table! {
    planner_settings (tenant_id) {
        tenant_id -> Varchar,
        night_shift_recovery_days -> Int2,
        min_rest_hours -> Float8,
        max_consecutive_days -> Int2,
        max_working_days_per_week -> Int2,
        equality_weight -> Int4,
        priority_weight_high -> Int4,
        priority_weight_medium -> Int4,
        priority_weight_low -> Int4,
        monthly_hours_target_weight -> Int4,
        solver_time_limit_seconds -> Float8,
        solver_num_workers -> Int2,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
        weekly_min_hours -> Nullable<Float8>,
        weekly_max_hours -> Nullable<Float8>,
        weekly_hours_target_weight -> Int4,
        preference_weight -> Int4,
        skill_downgrade_weight -> Int4,
        fatigue_weight -> Int4,
        night_shift_fatigue_multiplier -> Float8,
        shift_continuity_weight -> Int4,
        shift_continuity_week_bonus -> Int4,
        wish_weight -> Int4,
        min_staffing_mode -> Varchar,
        keep_fixed_assignments -> Bool,
        personal_limits_mode -> Varchar,
        default_weekly_working_hours -> Float8,
        publish_lead_days -> Int2,
        freeze_days -> Int2,
        change_weight -> Int4,
        labor_law_profile -> Varchar,
        labor_law_averaging_weeks -> Int2,
        use_case -> Nullable<Varchar>,
        auto_plan_enabled -> Bool,
        auto_plan_every_weeks -> Int2,
        auto_plan_weekday -> Int2,
        auto_plan_time -> Time,
        auto_plan_start_date -> Nullable<Date>,
        auto_plan_range_unit -> Varchar,
        auto_plan_range_count -> Int2,
        auto_plan_armed_at -> Nullable<Timestamp>,
        auto_plan_last_run_on -> Nullable<Date>,
        auto_plan_last_outcome -> Nullable<Varchar>,
        auto_plan_last_note -> Nullable<Text>,
        auto_plan_last_task_id -> Nullable<Uuid>,
        auto_plan_last_started_at -> Nullable<Timestamp>,
        fairness_horizon_months -> Int2,
        fairness_weight -> Int4,
        max_consecutive_nights -> Int2,
        min_free_sundays_per_year -> Int2,
        isolated_day_weight -> Int4,
        backward_rotation_weight -> Int4,
        split_weekend_weight -> Int4,
    }
}

diesel::table! {
    employee_personal_limits (employee_id) {
        employee_id -> Uuid,
        tenant_id -> Varchar,
        max_nights_per_month -> Nullable<Int2>,
        max_weekends_per_month -> Nullable<Int2>,
        no_night_shifts -> Bool,
        preferred_days_off -> Array<Int2>,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
        date_of_birth -> Nullable<Date>,
        maternity_protection -> Bool,
        max_on_call_per_month -> Nullable<Int2>,
        home_workstation_id -> Nullable<Uuid>,
        is_pool -> Bool,
        max_lent_per_month -> Nullable<Int2>,
    }
}

diesel::table! {
    feature_settings (tenant_id) {
        tenant_id -> Varchar,
        disabled_features -> Array<Text>,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    wish_settings (tenant_id) {
        tenant_id -> Varchar,
        mode -> Varchar,
        window_start -> Nullable<Date>,
        window_end -> Nullable<Date>,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
        schedule_enabled -> Bool,
        schedule_unit -> Varchar,
        schedule_interval -> Int4,
        schedule_weekday -> Int2,
        schedule_day_of_month -> Int2,
        schedule_time -> Time,
        schedule_open_days -> Int4,
        schedule_start_date -> Nullable<Date>,
        schedule_applied_open -> Nullable<Bool>,
    }
}

diesel::table! {
    audit_logs (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        actor -> Nullable<Varchar>,
        action -> Varchar,
        entity_type -> Nullable<Varchar>,
        entity_id -> Nullable<Varchar>,
        changes -> Nullable<Text>,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    rotation_patterns (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        name -> Varchar,
        slots -> Jsonb,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    public_holidays (tenant_id, holiday_date) {
        tenant_id -> Varchar,
        holiday_date -> Date,
        name -> Varchar,
        state -> Varchar,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    holiday_syncs (tenant_id, year, state) {
        tenant_id -> Varchar,
        year -> Int4,
        state -> Varchar,
        last_synced_at -> Nullable<Timestamptz>,
        last_attempt_at -> Timestamptz,
        consecutive_failures -> Int4,
    }
}

diesel::table! {
    shift_swap_requests (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        requester_id -> Uuid,
        requester_date -> Date,
        requester_shift_id -> Uuid,
        requester_workstation_id -> Nullable<Uuid>,
        colleague_id -> Uuid,
        colleague_date -> Date,
        colleague_shift_id -> Uuid,
        colleague_workstation_id -> Nullable<Uuid>,
        status -> Varchar,
        decided_by -> Nullable<Varchar>,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    roster_months (tenant_id, month) {
        tenant_id -> Varchar,
        month -> Date,
        status -> Varchar,
        published_at -> Nullable<Timestamptz>,
        published_by -> Nullable<Varchar>,
        locked_at -> Nullable<Timestamptz>,
        locked_by -> Nullable<Varchar>,
        reopened -> Bool,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    roster_change_notices (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        employee_id -> Uuid,
        date -> Date,
        before -> Nullable<Jsonb>,
        after -> Nullable<Jsonb>,
        source -> Varchar,
        actor -> Nullable<Varchar>,
        reason -> Nullable<Text>,
        created_at -> Timestamptz,
        acknowledged_at -> Nullable<Timestamptz>,
    }
}

diesel::table! {
    leave_requests (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        employee_id -> Uuid,
        start_date -> Date,
        end_date -> Date,
        note -> Nullable<Text>,
        status -> Varchar,
        decided_by -> Nullable<Varchar>,
        decision_comment -> Nullable<Text>,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    leave_request_days (leave_request_id, unavailability_id) {
        leave_request_id -> Uuid,
        unavailability_id -> Uuid,
        date -> Date,
    }
}

diesel::table! {
    leave_blackouts (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        start_date -> Date,
        end_date -> Date,
        reason -> Nullable<Varchar>,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    leave_limits (tenant_id, capability_id) {
        tenant_id -> Varchar,
        capability_id -> Uuid,
        max_absent -> Int4,
    }
}

diesel::table! {
    notification_preferences (employee_id) {
        employee_id -> Uuid,
        tenant_id -> Varchar,
        email_enabled -> Bool,
        muted_events -> Array<Text>,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    notification_outbox (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        employee_id -> Nullable<Uuid>,
        recipient -> Varchar,
        event -> Varchar,
        subject -> Varchar,
        body -> Text,
        status -> Varchar,
        attempts -> Int4,
        next_attempt_at -> Timestamptz,
        last_error -> Nullable<Text>,
        created_at -> Timestamptz,
        sent_at -> Nullable<Timestamptz>,
    }
}

diesel::table! {
    roster_notice_deliveries (notice_id) {
        notice_id -> Uuid,
        queued_at -> Timestamptz,
    }
}

diesel::table! {
    open_shifts (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        date -> Date,
        shift_id -> Uuid,
        workstation_id -> Nullable<Uuid>,
        note -> Nullable<Text>,
        status -> Varchar,
        assigned_employee_id -> Nullable<Uuid>,
        created_by -> Nullable<Varchar>,
        decided_by -> Nullable<Varchar>,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    open_shift_volunteers (open_shift_id, employee_id) {
        open_shift_id -> Uuid,
        employee_id -> Uuid,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    calendar_feeds (employee_id) {
        employee_id -> Uuid,
        tenant_id -> Varchar,
        token_hash -> Varchar,
        created_at -> Timestamptz,
        last_fetched_at -> Nullable<Timestamptz>,
    }
}

diesel::table! {
    skill_mix_rules (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        kind -> Varchar,
        count -> Int4,
        capability_id -> Nullable<Uuid>,
        skill_group -> Nullable<Varchar>,
        min_level -> Nullable<Int2>,
        shift_id -> Nullable<Uuid>,
        workstation_id -> Nullable<Uuid>,
        mode -> Varchar,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    pairing_rules (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        kind -> Varchar,
        employee_id -> Uuid,
        partner_id -> Uuid,
        mode -> Varchar,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    availability_rules (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        employee_id -> Uuid,
        kind -> Varchar,
        shift_ids -> Array<Uuid>,
        weekdays -> Array<Int2>,
        mode -> Varchar,
        valid_from -> Nullable<Date>,
        valid_until -> Nullable<Date>,
        note -> Nullable<Varchar>,
        created_at -> Timestamptz,
    }
}

diesel::table! {
    saved_views (id) {
        id -> Uuid,
        tenant_id -> Varchar,
        owner_subject -> Varchar,
        owner_name -> Nullable<Varchar>,
        page -> Varchar,
        name -> Varchar,
        filters -> Jsonb,
        shared -> Bool,
        created_at -> Timestamptz,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    saved_view_preferences (tenant_id, user_subject, page) {
        tenant_id -> Varchar,
        user_subject -> Varchar,
        page -> Varchar,
        default_view_id -> Nullable<Uuid>,
        last_view_id -> Nullable<Uuid>,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    on_call_call_ins (employee_id, date) {
        tenant_id -> Varchar,
        employee_id -> Uuid,
        date -> Date,
        minutes -> Int4,
        note -> Nullable<Varchar>,
        recorded_by -> Nullable<Varchar>,
        updated_at -> Timestamptz,
    }
}

diesel::table! {
    workstation_demand (workstation_id, weekday) {
        tenant_id -> Varchar,
        workstation_id -> Uuid,
        weekday -> Int2,
        hours -> Array<Int2>,
    }
}

diesel::joinable!(planning_tasks -> optimized_shift_results (result_id));
diesel::joinable!(employee_available_shifts -> employees (employee_id));
diesel::joinable!(employee_available_shifts -> shifts (shift_id));
diesel::joinable!(employee_capabilities -> capabilities (capability_id));
diesel::joinable!(employee_capabilities -> employees (employee_id));
diesel::joinable!(workstation_required_capabilities -> capabilities (capability_id));
diesel::joinable!(workstation_required_capabilities -> workstations (workstation_id));
diesel::joinable!(unavailabilities -> employees (employee_id));
diesel::joinable!(unavailabilities -> shifts (shift_id));
diesel::joinable!(shift_wishes -> employees (employee_id));
diesel::joinable!(shift_wishes -> shifts (shift_id));
diesel::joinable!(shift_weekday_times -> shifts (shift_id));
diesel::joinable!(workstation_unavailabilities -> workstations (workstation_id));
diesel::joinable!(employee_shift_assignments -> employees (employee_id));
diesel::joinable!(employee_shift_assignments -> shifts (shift_id));
diesel::joinable!(confirmed_shift_plans -> employees (employee_id));
diesel::joinable!(confirmed_shift_plans -> shifts (shift_id));
diesel::joinable!(confirmed_shift_plans -> workstations (workstation_id));
diesel::joinable!(employee_personal_limits -> employees (employee_id));
diesel::joinable!(roster_change_notices -> employees (employee_id));
diesel::joinable!(leave_requests -> employees (employee_id));
diesel::joinable!(calendar_feeds -> employees (employee_id));
diesel::joinable!(leave_request_days -> leave_requests (leave_request_id));
diesel::joinable!(leave_limits -> capabilities (capability_id));
diesel::joinable!(notification_preferences -> employees (employee_id));
diesel::joinable!(roster_notice_deliveries -> roster_change_notices (notice_id));
diesel::joinable!(open_shift_volunteers -> open_shifts (open_shift_id));
diesel::joinable!(open_shift_volunteers -> employees (employee_id));
diesel::joinable!(open_shifts -> shifts (shift_id));

diesel::allow_tables_to_appear_in_same_query!(
    capabilities,
    employee_available_shifts,
    employee_capabilities,
    employees,
    shifts,
    shift_weekday_times,
    workstations,
    workstation_required_capabilities,
    unavailabilities,
    shift_wishes,
    employee_shift_assignments,
    confirmed_shift_plans,
    optimized_shift_results,
    planning_tasks,
    workstation_unavailabilities,
    audit_logs,
    planner_settings,
    wish_settings,
    feature_settings,
    rotation_patterns,
    employee_personal_limits,
    shift_swap_requests,
    roster_months,
    roster_change_notices,
    leave_requests,
    leave_request_days,
    leave_blackouts,
    leave_limits,
    notification_preferences,
    notification_outbox,
    roster_notice_deliveries,
    open_shifts,
    open_shift_volunteers,
    calendar_feeds,
    skill_mix_rules,
    pairing_rules,
    availability_rules,
    saved_views,
    saved_view_preferences,
    on_call_call_ins,
    workstation_demand,
);