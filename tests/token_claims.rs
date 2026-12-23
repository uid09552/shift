//! Who a token was issued by, and for which client.

mod common;

use serde_json::json;
use shift::services::token_verifier::{TokenError, TokenVerifier};

use common::TestKeys;

const ISSUER: &str = "https://shift.example/auth/realms/shift";

#[tokio::test]
async fn only_the_configured_issuer_and_clients_are_taken() {
    let keys = TestKeys::serve().await;
    let verifier = TokenVerifier::new(keys.jwks_url.clone()).expecting(ISSUER, "shift-gateway, shift-app");

    for client in ["shift-gateway", "shift-app"] {
        let token = keys.sign(json!({ "iss": ISSUER, "azp": client }));
        assert!(verifier.verify(&token).await.is_ok(), "{client}");
    }

    for claims in [
        json!({ "iss": ISSUER, "azp": "another-client" }),
        json!({ "iss": ISSUER }),
        json!({ "iss": "https://shift.example/auth/realms/other", "azp": "shift-gateway" }),
        json!({ "azp": "shift-gateway" }),
    ] {
        let result = verifier.verify(&keys.sign(claims.clone())).await;
        assert!(matches!(result, Err(TokenError::Invalid(_))), "{claims}: {result:?}");
    }
}

#[tokio::test]
async fn empty_settings_leave_both_checks_off() {
    let keys = TestKeys::serve().await;
    let verifier = TokenVerifier::new(keys.jwks_url.clone()).expecting("", "");

    assert!(verifier.verify(&keys.sign(json!({ "sub": "someone" }))).await.is_ok());
}
