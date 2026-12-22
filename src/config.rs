use figment::{providers::{Env, Format, Serialized, Yaml}, Figment};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Config {
    pub server: ServerConfig,
    pub database: DatabaseConfig,
    pub broker: BrokerConfig,
    pub optimizer: OptimizerConfig,
    pub tenant: TenantConfig,
    pub keycloak: KeycloakConfig,
    pub otel: OtelConfig,
    /// What GET /api/v1/info reports. Empty fields fall back to what the build
    /// baked in (see services::info).
    #[serde(default)]
    pub build: BuildConfig,
    /// Public-holiday source. Env: `SHIFT_HOLIDAYS__URL`, `SHIFT_HOLIDAYS__STATE`.
    #[serde(default)]
    pub holidays: HolidayConfig,
    #[serde(default)]
    pub auth: AuthConfig,
    /// The agent, asked for rule warnings on shift swaps. Env: `SHIFT_AGENT__URL`.
    #[serde(default)]
    pub agent: AgentConfig,
    /// Outgoing mail for notifications. Env: `SHIFT_SMTP__HOST` …
    #[serde(default)]
    pub smtp: SmtpConfig,
}

/// Where notification e-mails are sent through. An empty `host` switches
/// notifications off: nothing is queued and the server starts as before.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmtpConfig {
    #[serde(default)]
    pub host: String,
    #[serde(default = "default_smtp_port")]
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    /// The sender, e.g. `Shift <shift@example.org>`.
    #[serde(default = "default_smtp_from")]
    pub from: String,
    /// `starttls` (port 587), `tls` (implicit TLS, port 465) or `none`
    /// (plain, for a local relay or a test server only).
    #[serde(default = "default_smtp_tls")]
    pub tls: String,
    /// The UI's public address; mails link to it. Empty = no links.
    #[serde(default)]
    pub app_url: String,
}

fn default_smtp_port() -> u16 {
    587
}

fn default_smtp_from() -> String {
    "Shift <noreply@localhost>".to_string()
}

fn default_smtp_tls() -> String {
    "starttls".to_string()
}

impl Default for SmtpConfig {
    fn default() -> Self {
        Self {
            host: String::new(),
            port: default_smtp_port(),
            username: String::new(),
            password: String::new(),
            from: default_smtp_from(),
            tls: default_smtp_tls(),
            app_url: String::new(),
        }
    }
}

/// Where the agent's REST API is (e.g. `http://agent:8899`). Empty: shift swaps
/// are shown to the planner without rule warnings.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AgentConfig {
    #[serde(default)]
    pub url: String,
}

/// How access tokens are verified (signature, expiry, issue date, issuer,
/// client). Env: `SHIFT_AUTH__JWKS_URL`, `SHIFT_AUTH__ISSUER`,
/// `SHIFT_AUTH__CLIENTS`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AuthConfig {
    /// Keycloak's JWKS endpoint. Empty = derived from `keycloak.url` and
    /// `keycloak.realm`; with neither set, every request is refused outside dev mode.
    #[serde(default)]
    pub jwks_url: String,
    /// The `iss` of accepted tokens: the realm's public URL, e.g.
    /// `https://shift.example/auth/realms/shift`. Empty = not checked.
    #[serde(default)]
    pub issuer: String,
    /// Comma-separated clients (`azp`) whose tokens are accepted. Empty = any
    /// client of the realm.
    #[serde(default)]
    pub clients: String,
}

/// Where public holidays are fetched from (the api-feiertage.de JSON format)
/// and for which German federal state.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HolidayConfig {
    /// `false`: nothing is fetched and the planner sees no holidays.
    pub enabled: bool,
    pub url: String,
    /// Two-letter state code, e.g. `by` (Bavaria).
    pub state: String,
    /// Days after which an already fetched year is fetched again in the
    /// background, picking up corrections and newly declared holidays. `0`
    /// (the default) never refreshes by itself; a year is then fetched once,
    /// or when someone calls `POST /holidays/sync`.
    /// Env: `SHIFT_HOLIDAYS__REFRESH_INTERVAL_DAYS`.
    #[serde(default)]
    pub refresh_interval_days: u32,
    /// How many years after the current one the refresh covers (the current
    /// year always is). At most 3. Env: `SHIFT_HOLIDAYS__REFRESH_YEARS_AHEAD`.
    #[serde(default = "default_refresh_years_ahead")]
    pub refresh_years_ahead: u32,
}

fn default_refresh_years_ahead() -> u32 {
    1
}

impl Default for HolidayConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            url: "https://get.api-feiertage.de".to_string(),
            state: "by".to_string(),
            refresh_interval_days: 0,
            refresh_years_ahead: default_refresh_years_ahead(),
        }
    }
}

/// A deployment's own statement of what it runs, overriding the version the
/// build compiled in. Env: `SHIFT_BUILD__VERSION`, `SHIFT_BUILD__COMMIT`,
/// `SHIFT_BUILD__DATE`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BuildConfig {
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub commit: String,
    #[serde(default)]
    pub date: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServerConfig {
    pub port: u16,
    pub listen: String,
    pub verbose: bool,
    /// Solver runs one organization may start per minute; 0 = no limit.
    /// Env: `SHIFT_SERVER__SOLVER_RUNS_PER_MINUTE`.
    #[serde(default = "default_solver_runs_per_minute")]
    pub solver_runs_per_minute: usize,
}

pub const DEFAULT_SOLVER_RUNS_PER_MINUTE: usize = 10;

fn default_solver_runs_per_minute() -> usize {
    DEFAULT_SOLVER_RUNS_PER_MINUTE
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TenantConfig {
    /// When true, every request is scoped to `tenant_id` instead of resolving a tenant from an auth token.
    pub dev_mode: bool,
    /// Default tenant used in dev mode. Later this will come from the auth token instead.
    pub tenant_id: String,
}

/// Keycloak admin connection used by the user-management endpoints. Empty `url`
/// means "no Keycloak": the server still starts, and `/users` answers 503.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeycloakConfig {
    /// Base URL including Keycloak's relative path, e.g. `http://localhost:8080/auth`.
    pub url: String,
    pub realm: String,
    /// Confidential client whose service account carries the `realm-management`
    /// roles — `shift-gateway` in the shipped realm.
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatabaseConfig {
    pub url: String,
    pub user: String,
    pub password: String,
    pub host: String,
    pub port: u16,
    pub database: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrokerConfig {
    pub host: String,
    pub port: u16,
    /// Login for a NATS server that asks for one. Env: `SHIFT_BROKER__USER`,
    /// `SHIFT_BROKER__PASSWORD`. No password, no login.
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptimizerConfig {
    pub url: String,
}

/// OpenTelemetry export settings. Telemetry is off unless an endpoint is
/// configured here, on the command line, or via `OTEL_EXPORTER_OTLP_ENDPOINT`
/// — every field falls back to its standard OTel (or GitLab CI) environment
/// variable, so a plain `OTEL_*` environment needs no config file at all.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OtelConfig {
    /// OTLP collector base URL, e.g. `https://<id>.otel.gitlab-o11y.com:14317`
    /// (gRPC) or `:14318` (HTTP). Empty = telemetry disabled.
    /// Env: `OTEL_EXPORTER_OTLP_ENDPOINT`.
    pub endpoint: String,
    /// `grpc` or `http` (`http/protobuf` is accepted too).
    /// Env: `OTEL_EXPORTER_OTLP_PROTOCOL`.
    pub protocol: String,
    /// Comma-separated `key=value` pairs sent with every export, e.g. an
    /// auth token. Env: `OTEL_EXPORTER_OTLP_HEADERS`.
    pub headers: String,
    /// `service.name`. Env: `OTEL_SERVICE_NAME`.
    pub service_name: String,
    /// `service.version` — the deployed commit. Env: `CI_COMMIT_SHA`.
    pub service_version: String,
    /// `deployment.environment.name`. Env: `CI_ENVIRONMENT_NAME`.
    pub environment: String,
    /// `gitlab.project.id` — required for GitLab Duo. Env: `CI_PROJECT_ID`.
    pub gitlab_project_id: String,
    /// `gitlab.project.name`. Env: `CI_PROJECT_NAME`.
    pub gitlab_project_name: String,
    /// Head-based sampling ratio for root spans, 0.0–1.0. Sampling decisions
    /// of an incoming trace are always respected.
    pub sample_ratio: f64,
}

impl OtelConfig {
    /// Fills every empty field from its standard environment variable.
    /// Config file and CLI values win over the environment.
    pub fn with_env_fallbacks(mut self) -> Self {
        fn env_or(current: String, keys: &[&str]) -> String {
            if !current.is_empty() {
                return current;
            }
            keys.iter()
                .find_map(|k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()))
                .unwrap_or_default()
        }

        self.endpoint = env_or(self.endpoint, &["OTEL_EXPORTER_OTLP_ENDPOINT"]);
        self.protocol = env_or(self.protocol, &["OTEL_EXPORTER_OTLP_PROTOCOL"]);
        self.headers = env_or(self.headers, &["OTEL_EXPORTER_OTLP_HEADERS"]);
        self.service_name = env_or(self.service_name, &["OTEL_SERVICE_NAME"]);
        self.service_version = env_or(self.service_version, &["CI_COMMIT_SHA"]);
        self.environment = env_or(
            self.environment,
            &["OTEL_DEPLOYMENT_ENVIRONMENT", "CI_ENVIRONMENT_NAME"],
        );
        self.gitlab_project_id = env_or(self.gitlab_project_id, &["CI_PROJECT_ID"]);
        self.gitlab_project_name = env_or(self.gitlab_project_name, &["CI_PROJECT_NAME"]);

        if self.protocol.is_empty() {
            self.protocol = "grpc".to_string();
        }
        if self.service_name.is_empty() {
            self.service_name = "shift-backend".to_string();
        }
        self
    }

    /// Telemetry is exported only when an endpoint is known.
    pub fn enabled(&self) -> bool {
        !self.endpoint.trim().is_empty()
    }
}

impl Default for Config {
    fn default() -> Self {
        Self {
            server: ServerConfig {
                port: 8080,
                listen: "127.0.0.1".to_string(),
                verbose: false,
                solver_runs_per_minute: DEFAULT_SOLVER_RUNS_PER_MINUTE,
            },
            database: DatabaseConfig {
                url: "postgresql://shift_user:shift_password@localhost:5432/shift".to_string(),
                user: "shift_user".to_string(),
                password: "shift_password".to_string(),
                host: "localhost".to_string(),
                port: 5432,
                database: "shift".to_string(),
            },
            broker: BrokerConfig {
                host: "127.0.0.1".to_string(),
                port: 4222,
                user: None,
                password: None,
            },
            optimizer: OptimizerConfig {
                url: "http://localhost:8888".to_string(),
            },
            tenant: TenantConfig {
                dev_mode: false,
                tenant_id: "0".to_string(),
            },
            // Deliberately empty: user management is off until a deployment says
            // where its Keycloak is.
            keycloak: KeycloakConfig {
                url: String::new(),
                realm: "shift".to_string(),
                client_id: "shift-gateway".to_string(),
                client_secret: String::new(),
            },
            // Empty strings mean "take it from the environment" — see
            // OtelConfig::with_env_fallbacks. An empty endpoint disables OTel.
            otel: OtelConfig {
                endpoint: String::new(),
                protocol: String::new(),
                headers: String::new(),
                service_name: String::new(),
                service_version: String::new(),
                environment: String::new(),
                gitlab_project_id: String::new(),
                gitlab_project_name: String::new(),
                sample_ratio: 1.0,
            },
            build: BuildConfig::default(),
            holidays: HolidayConfig::default(),
            auth: AuthConfig::default(),
            agent: AgentConfig::default(),
            smtp: SmtpConfig::default(),
        }
    }
}

impl Config {
    pub fn from_env_and_args(args: &CliArgs) -> Result<Self, figment::Error> {
        let config_path = std::env::var("CONFIG_PATH").unwrap_or_else(|_| "config.yaml".to_string());
        let mut figment = Figment::new().merge(Serialized::defaults(Config::default()));

        if std::path::Path::new(&config_path).exists() {
            figment = figment.merge(Yaml::file(&config_path));
        }

        figment = figment
            // `__` separates the levels, so a nested setting has an environment
            // variable: SHIFT_KEYCLOAK__CLIENT_SECRET -> keycloak.client_secret.
            .merge(Env::prefixed("SHIFT_").split("__"))
            .merge(Env::raw());

        // Override with CLI args if provided
        if let Some(port) = args.port {
            figment = figment.merge(("server.port", port));
        }
        if let Some(listen) = args.listen.clone() {
            figment = figment.merge(("server.listen", listen));
        }
        if args.verbose {
            figment = figment.merge(("server.verbose", true));
        }
        if let Some(db_url) = args.database_url.clone() {
            figment = figment.merge(("database.url", db_url));
        }
        if let Some(db_user) = args.database_user.clone() {
            figment = figment.merge(("database.user", db_user));
        }
        if let Some(db_password) = args.database_password.clone() {
            figment = figment.merge(("database.password", db_password));
        }
        if let Some(db_host) = args.database_host.clone() {
            figment = figment.merge(("database.host", db_host));
        }
        if let Some(db_port) = args.database_port {
            figment = figment.merge(("database.port", db_port));
        }
        if let Some(db_name) = args.database_name.clone() {
            figment = figment.merge(("database.database", db_name));
        }
        if let Some(broker_host) = args.broker_host.clone() {
            figment = figment.merge(("broker.host", broker_host));
        }
        if let Some(broker_port) = args.broker_port {
            figment = figment.merge(("broker.port", broker_port));
        }
        if let Some(optimizer_url) = args.optimizer_url.clone() {
            figment = figment.merge(("optimizer.url", optimizer_url));
        }
        if args.dev_mode {
            figment = figment.merge(("tenant.dev_mode", true));
        }
        if let Some(tenant_id) = args.tenant_id.clone() {
            figment = figment.merge(("tenant.tenant_id", tenant_id));
        }
        if let Some(keycloak_url) = args.keycloak_url.clone() {
            figment = figment.merge(("keycloak.url", keycloak_url));
        }
        if let Some(keycloak_realm) = args.keycloak_realm.clone() {
            figment = figment.merge(("keycloak.realm", keycloak_realm));
        }
        if let Some(keycloak_client_id) = args.keycloak_client_id.clone() {
            figment = figment.merge(("keycloak.client_id", keycloak_client_id));
        }
        if let Some(keycloak_client_secret) = args.keycloak_client_secret.clone() {
            figment = figment.merge(("keycloak.client_secret", keycloak_client_secret));
        }
        if let Some(otel_endpoint) = args.otel_endpoint.clone() {
            figment = figment.merge(("otel.endpoint", otel_endpoint));
        }
        if let Some(otel_protocol) = args.otel_protocol.clone() {
            figment = figment.merge(("otel.protocol", otel_protocol));
        }
        if let Some(otel_service_name) = args.otel_service_name.clone() {
            figment = figment.merge(("otel.service_name", otel_service_name));
        }

        let mut config: Config = figment.extract()?;
        config.otel = config.otel.with_env_fallbacks();
        Ok(config)
    }
}

#[derive(Debug, Clone)]
pub struct CliArgs {
    pub port: Option<u16>,
    pub listen: Option<String>,
    pub verbose: bool,
    pub database_url: Option<String>,
    pub database_user: Option<String>,
    pub database_password: Option<String>,
    pub database_host: Option<String>,
    pub database_port: Option<u16>,
    pub database_name: Option<String>,
    pub broker_host: Option<String>,
    pub broker_port: Option<u16>,
    pub optimizer_url: Option<String>,
    pub dev_mode: bool,
    pub tenant_id: Option<String>,
    pub keycloak_url: Option<String>,
    pub keycloak_realm: Option<String>,
    pub keycloak_client_id: Option<String>,
    pub keycloak_client_secret: Option<String>,
    pub otel_endpoint: Option<String>,
    pub otel_protocol: Option<String>,
    pub otel_service_name: Option<String>,
}
#[cfg(test)]
mod holiday_config_tests {
    use super::*;

    #[test]
    fn the_refresh_is_off_by_default_and_a_config_without_it_still_loads() {
        let defaults = HolidayConfig::default();
        assert_eq!(defaults.refresh_interval_days, 0);
        assert_eq!(defaults.refresh_years_ahead, 1);

        // A config file written before these options existed.
        let old: HolidayConfig =
            serde_json::from_str(r#"{"enabled":true,"url":"https://x.test","state":"by"}"#).unwrap();
        assert_eq!(old.refresh_interval_days, 0);
        assert_eq!(old.refresh_years_ahead, 1);

        let set: HolidayConfig = serde_json::from_str(
            r#"{"enabled":true,"url":"https://x.test","state":"by","refresh_interval_days":30,"refresh_years_ahead":2}"#,
        )
        .unwrap();
        assert_eq!((set.refresh_interval_days, set.refresh_years_ahead), (30, 2));
    }
}
