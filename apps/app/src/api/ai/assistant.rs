use crate::api::tools::LauncherTools;
use launcher_tools::{
    ExecutionContext, ExecutionScope, ToolOutput, ToolRuntime, registry,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Mutex};
use tauri::{Manager, WebviewWindow};
use theseus::ai::{
    self,
    chat::{ChatMessage, ChatModel, ChatTurn, ToolCall},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const READ_TOOLS: &[&str] = &[
    "instance_list",
    "instance_get",
    "content_list",
    "resource_search",
    "resource_get",
    "resource_list_releases",
    "resource_get_release",
    "resource_list_sources",
    "install_job_get",
    "install_job_list",
    "install_job_missing_files",
    "operations_get",
    "instance_check_installation",
    "settings_get",
    "settings_get_schema",
    "account_list",
    "account_get_default",
    "skin_list",
    "java_list",
];

const ACTION_TOOLS: &[&str] = &[
    "instance_create",
    "instance_rename",
    "resource_prepare_install",
    "resource_execute_plan",
    "modpack_prepare_install",
    "modpack_execute_install",
    "instance_reinstall",
    "install_job_repair_and_retry",
    "settings_patch",
    "account_set_default",
    "account_add_offline",
    "skin_equip",
    "skin_import",
];

const FILE_TOOLS: &[&str] = &[
    "content_remove",
    "content_set_enabled",
    "instance_delete_preview",
    "instance_delete",
];

const LOG_TOOLS: &[&str] = &["logs_list", "logs_read", "logs_search"];

#[derive(Default)]
pub(super) struct AssistantRequests(Mutex<HashMap<Uuid, CancellationToken>>);

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct AssistantOptions {
    allow_preview: bool,
    allow_remove: bool,
    share_logs: bool,
    instance_id: Option<String>,
}

impl AssistantOptions {
    fn allows(&self, name: &str) -> bool {
        READ_TOOLS.contains(&name)
            || ACTION_TOOLS.contains(&name)
            || self.allow_remove && FILE_TOOLS.contains(&name)
            || self.share_logs
                && self.instance_id.is_some()
                && LOG_TOOLS.contains(&name)
    }
}

fn needs_review(name: &str) -> bool {
    matches!(
        name,
        "content_remove"
            | "content_set_enabled"
            | "instance_delete"
            | "settings_patch"
            | "account_set_default"
            | "account_add_offline"
            | "skin_equip"
            | "skin_import"
    )
}

fn check_call(
    options: &AssistantOptions,
    call: &ToolCall,
    confirmed: bool,
) -> Result<(), String> {
    if !options.allows(&call.name) {
        return Err("This action is unavailable in the AI assistant or disabled in its settings".into());
    }
    if needs_review(&call.name) && !confirmed {
        return Err("The user declined this action in the launcher".into());
    }
    if LOG_TOOLS.contains(&call.name.as_str())
        && call.args["instance_id"].as_str() != options.instance_id.as_deref()
    {
        return Err("Log sharing only applies to the selected instance".into());
    }
    if call.name == "settings_patch" {
        let fields: serde_json::Map<String, Value> = serde_json::from_str(
            call.args["patch_json"]
                .as_str()
                .ok_or("Expected a launcher settings patch")?,
        )
        .map_err(|_| "Expected a launcher settings patch")?;
        if fields.keys().any(|key| {
            !matches!(
                key.as_str(),
                "memory"
                    | "game_resolution"
                    | "force_fullscreen"
                    | "maximize_window"
                    | "locale"
                    | "theme"
                    | "minecraft_metadata_source"
                    | "minecraft_file_source"
                    | "modrinth_source"
                    | "curseforge_source"
            )
        }) {
            return Err(
                "This setting is outside the AI assistant's supported settings"
                    .into(),
            );
        }
    }
    if call.name == "modpack_prepare_install"
        && call.args.get("instance_id").is_some()
    {
        return Err(
            "The AI assistant installs modpacks into new instances".into()
        );
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn ai_assistant_turn(
    requests: tauri::State<'_, AssistantRequests>,
    request_id: Uuid,
    provider_id: String,
    model_id: String,
    messages: Vec<ChatMessage>,
    options: AssistantOptions,
    stream: tauri::ipc::Channel<String>,
) -> Result<ChatMessage, String> {
    let token = CancellationToken::new();
    {
        let mut active = requests.0.lock().map_err(|e| e.to_string())?;
        if active.contains_key(&request_id) || active.len() >= 4 {
            return Err("An AI request is already running".into());
        }
        active.insert(request_id, token.clone());
    }
    let mut tools: Vec<Value> = registry::catalog()
        .iter()
        .filter(|entry| options.allows(&entry.name))
        .map(|entry| {
            let mut parameters = serde_json::to_value(&entry.input_schema).expect("tool schema");
            if entry.name == "skin_import" {
                let properties = parameters["properties"].as_object_mut().expect("tool properties");
                properties.remove("png_base64");
                properties.remove("cape_id");
                properties.insert("attachment".into(), json!({"type":"string"}));
                parameters["required"] = json!(["attachment", "variant"]);
            }
            json!({
            "type": "function",
            "function": {
                "name": entry.name,
                "description": if entry.name == "skin_import" {
                    "Import and equip a local Minecraft skin PNG. Use the exact attached filename as attachment, and select the requested classic or slim variant."
                } else {
                    entry.description.as_ref()
                },
                "parameters": parameters,
            }
        })
        })
        .collect();
    tools.push(json!({
        "type":"function",
        "function":{
            "name":"resource_resolve_link",
            "description":"Resolve an exact Modrinth or CurseForge project page to its source-qualified project ID and official URL. Does not download anything.",
            "parameters":{"type":"object","properties":{"url":{"type":"string"}},"required":["url"],"additionalProperties":false}
        }
    }));
    let emit = |kind: &str, text: &str| {
        if kind == "delta" {
            let _ = stream.send(text.to_string());
        }
    };
    let result = tokio::select! {
        biased;
        _ = token.cancelled() => Err("AI request stopped".into()),
        result = async {
            let model = ChatModel::prepare(&provider_id, &model_id).await?;
            model.turn(ChatTurn { messages, tools }, &emit).await
        } => result.map_err(|error| error.to_string()),
    };
    requests
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .remove(&request_id);
    result
}

#[tauri::command]
pub(super) fn ai_assistant_cancel(
    requests: tauri::State<'_, AssistantRequests>,
    request_id: Uuid,
) {
    if let Ok(active) = requests.0.lock() {
        if let Some(token) = active.get(&request_id) {
            token.cancel();
        }
    }
}

#[tauri::command]
pub(super) async fn ai_assistant_tool(
    runtime: tauri::State<'_, LauncherTools>,
    session_id: Uuid,
    call: ToolCall,
    options: AssistantOptions,
    confirmed: bool,
) -> Result<ToolOutput, String> {
    if !ai::get_state()
        .await
        .map_err(|e| e.to_string())?
        .settings
        .enabled
    {
        return Err("Enable AI before running assistant tools".into());
    }
    let token = CancellationToken::new();
    let scope = ExecutionScope::new(format!("assistant:{session_id}"), {
        let token = token.clone();
        move |_| Ok(token.clone())
    })
    .with_preview_policy(options.allow_preview);
    let runtime: &std::sync::Arc<ToolRuntime> = &runtime.0;
    let context = ExecutionContext::new(scope, token);
    if call.name == "resource_resolve_link" {
        return resolve_link(
            runtime,
            context,
            call.args["url"].as_str().unwrap_or_default(),
        )
        .await;
    }
    check_call(&options, &call, confirmed)?;
    let mut arguments = call
        .args
        .as_object()
        .ok_or("Invalid tool arguments")?
        .clone();
    if matches!(
        call.name.as_str(),
        "resource_search" | "content_list" | "instance_list"
    ) {
        let limit = arguments.get("limit").and_then(Value::as_u64).unwrap_or(8);
        arguments.insert("limit".into(), json!(limit.min(12)));
    }
    let mut output = runtime
        .call(&call.name, arguments, context)
        .await
        .map_err(|error| error.to_string())?;
    if LOG_TOOLS.contains(&call.name.as_str()) {
        let state = theseus::State::get().await.map_err(|e| e.to_string())?;
        let sanitized = theseus::install::censor_shared_text(
            output.structured_content.to_string(),
            &state,
        )
        .await
        .map_err(|e| e.to_string())?;
        let sanitized = serde_json::from_str(&sanitized)
            .unwrap_or_else(|_| json!({"text": sanitized}));
        output = ToolOutput {
            is_error: output.is_error,
            ..ToolOutput::structured(sanitized)
        };
    }
    Ok(output)
}

async fn resolve_link(
    runtime: &std::sync::Arc<ToolRuntime>,
    context: ExecutionContext,
    input: &str,
) -> Result<ToolOutput, String> {
    let url = tauri::Url::parse(input).map_err(|_| "Invalid project URL")?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Expected a Modrinth or CurseForge project page".into());
    }
    let path: Vec<_> = url
        .path_segments()
        .into_iter()
        .flatten()
        .filter(|part| !part.is_empty())
        .collect();
    let (source, category, slug) = match (url.host_str(), path.as_slice()) {
        (Some("modrinth.com" | "www.modrinth.com"), [category, slug, ..]) => {
            ("modrinth", *category, *slug)
        }
        (
            Some("curseforge.com" | "www.curseforge.com"),
            ["minecraft", category, slug, ..],
        ) => ("curseforge", *category, *slug),
        (
            Some("curseforge.com" | "www.curseforge.com"),
            ["projects", id, ..],
        ) => ("curseforge", "project", *id),
        _ => {
            return Err(
                "Expected a Modrinth or CurseForge Minecraft project page"
                    .into(),
            );
        }
    };
    if slug.len() > 128
        || !slug
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("Invalid project ID or slug in URL".into());
    }
    if category == "project" || (source == "modrinth" && slug.len() == 8) {
        let result = runtime
            .call(
                "resource_get",
                json!({"source": source,"project_id": slug})
                    .as_object()
                    .unwrap()
                    .clone(),
                context.clone(),
            )
            .await
            .map_err(|e| e.to_string())?;
        let exact: Vec<_> = result.structured_content["projects"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|row| {
                row["source"] == source
                    && (row["project_id"] == slug || row["slug"] == slug)
            })
            .collect();
        if !exact.is_empty() {
            return Ok(ToolOutput::structured(json!({"projects": exact})));
        }
    }
    let kind = match category {
        "mod" | "mc-mods" => "mod",
        "resourcepack" | "texture-packs" => "resource_pack",
        "shader" | "shaders" => "shader",
        "modpack" | "modpacks" => "mod_pack",
        "datapack" | "data-packs" => "data_pack",
        "project" if source == "modrinth" => "",
        _ => {
            return Err(
                "This project link could not be resolved in its provider"
                    .into(),
            );
        }
    };
    let chosen_kind = [kind];
    let kinds: &[&str] = if kind.is_empty() {
        &["mod", "resource_pack", "shader", "mod_pack"]
    } else {
        &chosen_kind
    };
    let query = slug.replace(['-', '_'], " ");
    for resource_type in kinds {
        let result = runtime.call(
            "resource_search",
            json!({"source":source,"query":query,"resource_type":resource_type,"limit":30}).as_object().unwrap().clone(),
            context.clone(),
        ).await.map_err(|e| e.to_string())?;
        let exact: Vec<_> = result.structured_content["items"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|row| {
                row["source"] == source
                    && row["slug"]
                        .as_str()
                        .is_some_and(|s| s.eq_ignore_ascii_case(slug))
            })
            .collect();
        if exact.len() == 1 {
            return Ok(ToolOutput::structured(json!({"projects": exact})));
        }
    }
    Err("No exact project matched this link in the requested provider".into())
}

#[tauri::command]
pub(super) async fn ai_assistant_instances() -> Result<Vec<Value>, String> {
    let mut instances = theseus::instance::list()
        .await
        .map_err(|error| error.to_string())?;
    instances.sort_by_key(|metadata| metadata.instance.name.to_lowercase());
    Ok(instances
        .into_iter()
        .map(|metadata| {
            json!({
                "instance_id": metadata.instance.id,
                "name": metadata.instance.name,
                "game_version": metadata.applied_content_set.game_version,
                "loader": metadata.applied_content_set.loader,
            })
        })
        .collect())
}

#[tauri::command]
pub(super) async fn ai_assistant_redact(
    text: String,
) -> Result<String, String> {
    if text.len() > 220_000 {
        return Err("Attachment text exceeds the assistant's size limit".into());
    }
    let state = theseus::State::get().await.map_err(|e| e.to_string())?;
    theseus::install::censor_shared_text(text, &state)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(super) async fn ai_assistant_window<R: tauri::Runtime>(
    window: WebviewWindow<R>,
) -> Result<(), String> {
    let app = window.app_handle();
    if let Some(existing) = app.get_webview_window("assistant") {
        return existing.set_focus().map_err(|e| e.to_string());
    }
    tauri::WebviewWindowBuilder::new(
        app,
        "assistant",
        tauri::WebviewUrl::App("index.html?assistant=window".into()),
    )
    .title("Axolotl AI")
    .inner_size(920.0, 720.0)
    .min_inner_size(570.0, 460.0)
    .center()
    .build()
    .map(|_| ())
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restricts_destructive_actions_log_scope_and_sensitive_settings() {
        let mut options = AssistantOptions::default();
        let mut call = ToolCall {
            id: "test".into(),
            name: "content_remove".into(),
            args: json!({}),
        };
        assert!(check_call(&options, &call, true).is_err());
        options.allow_remove = true;
        assert!(check_call(&options, &call, false).is_err());
        assert!(check_call(&options, &call, true).is_ok());

        options.share_logs = true;
        options.instance_id = Some("selected".into());
        call.name = "logs_read".into();
        call.args = json!({"instance_id": "other"});
        assert!(check_call(&options, &call, true).is_err());
        call.args = json!({"instance_id": "selected"});
        assert!(check_call(&options, &call, false).is_ok());

        call.name = "settings_patch".into();
        call.args = json!({"patch_json":"{\"ignore_ssl_errors\":true}"});
        assert!(check_call(&options, &call, true).is_err());
        call.args = json!({"patch_json":"{\"memory\":4096}"});
        assert!(check_call(&options, &call, true).is_ok());
    }

    #[test]
    fn tool_catalog_matches_registered_launcher_tools() {
        for name in READ_TOOLS
            .iter()
            .chain(ACTION_TOOLS)
            .chain(FILE_TOOLS)
            .chain(LOG_TOOLS)
        {
            assert!(registry::get(name).is_some(), "{name}");
        }
        assert!(!AssistantOptions::default().allows("ui_click"));
    }
}
