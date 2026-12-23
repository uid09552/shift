-- Per-tenant switches for optional UI modules. One row per tenant, created on
-- first write; no row means every feature is on, which is how the app behaved
-- before this table existed. `disabled_features` holds the keys of the modules
-- an admin switched off (see services/features.rs for the catalogue).
CREATE TABLE feature_settings (
    tenant_id VARCHAR(255) PRIMARY KEY,
    disabled_features TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
