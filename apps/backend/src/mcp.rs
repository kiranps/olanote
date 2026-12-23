use crate::{
    database::{self, CreatePageInput, PageError, UpdatePageInput},
    state::AppState,
};
use rmcp::{
    ErrorData as McpError, ServerHandler,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock},
    schemars, tool, tool_handler, tool_router,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::sync::Arc;

#[derive(Clone)]
pub struct OlanoteMcp {
    state: Arc<AppState>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct GetPageParams {
    #[schemars(description = "ID of the page to retrieve")]
    pub id: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreatePageParams {
    #[serde(default)]
    #[schemars(
        schema_with = "nullable_string_schema",
        description = "Optional page ID; a UUID v4 is generated when omitted"
    )]
    pub id: Option<String>,
    #[serde(default)]
    #[schemars(
        schema_with = "nullable_string_schema",
        description = "Optional parent page ID; omit or use null for a root page"
    )]
    pub parent_id: Option<String>,
    #[serde(default)]
    #[schemars(
        schema_with = "nullable_string_schema",
        description = "Page title; defaults to an empty string"
    )]
    pub title: Option<String>,
    #[serde(default)]
    #[schemars(
        schema_with = "document_schema",
        description = "BlockNote document as a JSON array; defaults to []"
    )]
    pub document: Option<Value>,
    #[serde(default)]
    #[schemars(
        schema_with = "nullable_integer_schema",
        description = "Sort order; defaults to one greater than the current maximum"
    )]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePageParams {
    #[schemars(description = "ID of the page to update")]
    pub id: String,
    #[serde(default, deserialize_with = "double_option")]
    #[schemars(
        schema_with = "nullable_string_schema",
        description = "New parent page ID, null to move to the root, or omit to leave unchanged"
    )]
    pub parent_id: Option<Option<String>>,
    #[serde(default)]
    #[schemars(schema_with = "nullable_string_schema", description = "New page title")]
    pub title: Option<String>,
    #[serde(default)]
    #[schemars(
        schema_with = "document_schema",
        description = "New BlockNote document as a JSON array"
    )]
    pub document: Option<Value>,
    #[serde(default)]
    #[schemars(
        schema_with = "nullable_integer_schema",
        description = "New sort order"
    )]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeletePageParams {
    #[schemars(description = "ID of the page to delete")]
    pub id: String,
    #[serde(default)]
    #[schemars(description = "Delete the page and all descendants when true; default false")]
    pub cascade: bool,
}

#[tool_router]
impl OlanoteMcp {
    pub fn new(state: Arc<AppState>) -> Self {
        Self { state }
    }

    #[tool(
        description = "List OlaNote pages as metadata ordered by sort order without full document content"
    )]
    async fn list_pages(&self) -> Result<CallToolResult, McpError> {
        Ok(match database::list_pages(&self.state).await {
            Ok(pages) => json_result(&pages)?,
            Err(error) => tool_error(error),
        })
    }

    #[tool(description = "Get one OlaNote page by ID including its BlockNote document JSON")]
    async fn get_page(
        &self,
        Parameters(params): Parameters<GetPageParams>,
    ) -> Result<CallToolResult, McpError> {
        Ok(match database::get_page(&self.state, &params.id).await {
            Ok(page) => json_result(&page)?,
            Err(error) => tool_error(error),
        })
    }

    #[tool(
        description = "Create an OlaNote page with optional id, parent, title, document, and sort order"
    )]
    async fn create_page(
        &self,
        Parameters(params): Parameters<CreatePageParams>,
    ) -> Result<CallToolResult, McpError> {
        let input = CreatePageInput {
            id: params.id,
            parent_id: params.parent_id,
            title: params.title,
            document: params.document,
            sort_order: params.sort_order,
        };
        Ok(match database::create_page(&self.state, input).await {
            Ok(page) => json_result(&page)?,
            Err(error) => tool_error(error),
        })
    }

    #[tool(
        description = "Partially update an OlaNote page's parent, title, document, or sort order"
    )]
    async fn update_page(
        &self,
        Parameters(params): Parameters<UpdatePageParams>,
    ) -> Result<CallToolResult, McpError> {
        let id = params.id;
        let input = UpdatePageInput {
            parent_id: params.parent_id,
            title: params.title,
            document: params.document,
            sort_order: params.sort_order,
        };
        Ok(match database::update_page(&self.state, &id, input).await {
            Ok(page) => json_result(&page)?,
            Err(error) => tool_error(error),
        })
    }

    #[tool(
        description = "Delete an OlaNote page; set cascade=true to delete all descendant pages too"
    )]
    async fn delete_page(
        &self,
        Parameters(params): Parameters<DeletePageParams>,
    ) -> Result<CallToolResult, McpError> {
        let id = params.id;
        match database::delete_page(&self.state, &id, params.cascade).await {
            Ok(()) => json_result(&serde_json::json!({
                "deleted": id,
                "cascade": params.cascade,
            })),
            Err(error) => Ok(tool_error(error)),
        }
    }
}

#[tool_handler(
    name = "olanote",
    version = "0.1.0",
    instructions = "Read and edit OlaNote pages for the configured user. Use list_pages to discover pages and get_page before editing content."
)]
impl ServerHandler for OlanoteMcp {}

fn nullable_string_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "anyOf": [
            {"type": "string"},
            {"type": "null"}
        ]
    })
}

fn nullable_integer_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "anyOf": [
            {"type": "integer"},
            {"type": "null"}
        ]
    })
}

fn document_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "type": "array",
        "items": {
            "type": "object",
            "additionalProperties": true
        }
    })
}

fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn json_result<T: Serialize>(value: &T) -> Result<CallToolResult, McpError> {
    let text = serde_json::to_string(value)
        .map_err(|error| McpError::internal_error(error.to_string(), None))?;
    Ok(CallToolResult::success(vec![ContentBlock::text(text)]))
}

fn tool_error(error: PageError) -> CallToolResult {
    let message = match error {
        PageError::Internal(error) => {
            eprintln!("MCP tool error: {error:#}");
            "Internal error while accessing OlaNote storage.".to_owned()
        }
        error => error.to_string(),
    };
    CallToolResult::error(vec![ContentBlock::text(message)])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_params_distinguish_missing_null_and_value_parent() {
        let missing: UpdatePageParams = serde_json::from_str(r#"{"id":"page"}"#).unwrap();
        assert_eq!(missing.parent_id, None);

        let root: UpdatePageParams =
            serde_json::from_str(r#"{"id":"page","parentId":null}"#).unwrap();
        assert_eq!(root.parent_id, Some(None));

        let moved: UpdatePageParams =
            serde_json::from_str(r#"{"id":"page","parentId":"parent"}"#).unwrap();
        assert_eq!(moved.parent_id, Some(Some("parent".into())));
    }

    #[test]
    fn tool_router_exposes_crud_tools() {
        let tools = OlanoteMcp::tool_router().list_all();
        let names = tools
            .iter()
            .map(|tool| tool.name.to_string())
            .collect::<Vec<_>>();
        for expected in [
            "list_pages",
            "get_page",
            "create_page",
            "update_page",
            "delete_page",
        ] {
            assert!(
                names.iter().any(|name| name == expected),
                "missing {expected}"
            );
        }
        for tool in tools {
            let Some(properties) = tool
                .input_schema
                .get("properties")
                .and_then(Value::as_object)
            else {
                continue;
            };
            for (name, schema) in properties {
                let object = schema
                    .as_object()
                    .unwrap_or_else(|| panic!("{} property {name} must be an object", tool.name));
                assert!(
                    !object.is_empty(),
                    "{} property {name} is unconstrained",
                    tool.name
                );
                assert!(
                    !matches!(object.get("type"), Some(Value::Array(_))),
                    "{} property {name} uses a nullable type array",
                    tool.name
                );
            }
        }
        let create = OlanoteMcp::tool_router()
            .list_all()
            .into_iter()
            .find(|tool| tool.name == "create_page")
            .unwrap();
        assert_eq!(
            create
                .input_schema
                .get("properties")
                .and_then(|properties| properties.get("document"))
                .and_then(|document| document.get("type")),
            Some(&Value::from("array"))
        );
    }
}
