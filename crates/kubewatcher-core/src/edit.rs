//! Editing a resource in general: a form for the fields that change most (replicas, images,
//! env, pull policy, cpu and memory) that becomes one JSON patch, or the whole YAML, which
//! replaces the object. Both say exactly what changes before anything runs.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::helpers::{argv, shell_join};
use crate::ops::{Plan, ResourceKind, RunAs, with_namespace};

/// One environment variable; `raw` is the entry as the cluster has it, so variables that
/// come from a secret or a config map (`valueFrom`) survive a change to the others.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EnvVar {
    pub name: String,
    /// Literal value; `None` when it comes from somewhere else.
    pub value: Option<String>,
    /// Where it comes from ("secret db/password"), shown instead of a value.
    pub from: Option<String>,
    pub raw: Value,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Amounts {
    pub cpu: String,
    pub memory: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Container {
    pub name: String,
    pub image: String,
    pub pull_policy: String,
    pub env: Vec<EnvVar>,
    pub requests: Amounts,
    pub limits: Amounts,
    /// `resources` as the cluster has it, so other entries (GPUs, ephemeral storage) stay.
    pub raw_resources: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WorkloadSpec {
    /// `None` for kinds without replicas (DaemonSets).
    pub replicas: Option<i64>,
    pub containers: Vec<Container>,
}

/// Whether the form works for a kind: workloads with a pod template.
pub fn has_form(kind: &ResourceKind) -> bool {
    kind.restart
}

pub fn read_spec(kind: &ResourceKind, name: &str, namespace: Option<&str>) -> Vec<String> {
    with_namespace(argv(&["kubectl", "get", &format!("{}/{name}", kind.name), "-o", "json"]), namespace)
}

pub fn read_yaml(kind: &ResourceKind, name: &str, namespace: Option<&str>) -> Vec<String> {
    with_namespace(argv(&["kubectl", "get", &format!("{}/{name}", kind.name), "-o", "yaml"]), namespace)
}

fn text(value: &Value, key: &str) -> String {
    value.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn env_source(from: &Value) -> String {
    let pick = |key: &str| from.get(key);
    if let Some(s) = pick("secretKeyRef") {
        format!("secret {}/{}", text(s, "name"), text(s, "key"))
    } else if let Some(c) = pick("configMapKeyRef") {
        format!("config map {}/{}", text(c, "name"), text(c, "key"))
    } else if let Some(f) = pick("fieldRef") {
        format!("field {}", text(f, "fieldPath"))
    } else if let Some(r) = pick("resourceFieldRef") {
        format!("resource {}", text(r, "resource"))
    } else {
        "elsewhere".to_string()
    }
}

/// The form's fields from `kubectl get … -o json`.
pub fn parse_spec(kind: &ResourceKind, json: &str) -> Result<WorkloadSpec, String> {
    let object: Value = serde_json::from_str(json).map_err(|e| format!("unexpected answer from kubectl: {e}"))?;
    let spec = &object["spec"];
    let containers = spec["template"]["spec"]["containers"].as_array().ok_or("it has no containers")?;
    let amounts = |resources: &Value, which: &str| Amounts {
        cpu: resources[which]["cpu"].as_str().map(String::from).unwrap_or_default(),
        memory: resources[which]["memory"].as_str().map(String::from).unwrap_or_default(),
    };
    Ok(WorkloadSpec {
        replicas: if kind.scale { Some(spec["replicas"].as_i64().unwrap_or(1)) } else { None },
        containers: containers
            .iter()
            .map(|c| {
                let resources = c.get("resources").cloned().unwrap_or(Value::Object(Map::new()));
                Container {
                    name: text(c, "name"),
                    image: text(c, "image"),
                    pull_policy: text(c, "imagePullPolicy"),
                    env: c["env"]
                        .as_array()
                        .map(|vars| {
                            vars.iter()
                                .map(|v| EnvVar {
                                    name: text(v, "name"),
                                    value: v.get("valueFrom").is_none().then(|| text(v, "value")),
                                    from: v.get("valueFrom").map(env_source),
                                    raw: v.clone(),
                                })
                                .collect()
                        })
                        .unwrap_or_default(),
                    requests: amounts(&resources, "requests"),
                    limits: amounts(&resources, "limits"),
                    raw_resources: resources,
                }
            })
            .collect(),
    })
}

fn env_json(vars: &[EnvVar]) -> Value {
    Value::Array(
        vars.iter()
            .map(|v| match &v.value {
                // A literal: what the form says. From elsewhere: as it was.
                Some(value) => json!({ "name": v.name, "value": value }),
                None => v.raw.clone(),
            })
            .collect(),
    )
}

fn resources_json(c: &Container) -> Value {
    let mut resources = c.raw_resources.as_object().cloned().unwrap_or_default();
    for (which, amounts) in [("requests", &c.requests), ("limits", &c.limits)] {
        let mut map = resources.get(which).and_then(Value::as_object).cloned().unwrap_or_default();
        for (key, value) in [("cpu", &amounts.cpu), ("memory", &amounts.memory)] {
            if value.trim().is_empty() {
                map.remove(key);
            } else {
                map.insert(key.to_string(), Value::String(value.trim().to_string()));
            }
        }
        if map.is_empty() {
            resources.remove(which);
        } else {
            resources.insert(which.to_string(), Value::Object(map));
        }
    }
    Value::Object(resources)
}

fn show(value: &str) -> &str {
    if value.is_empty() { "(none)" } else { value }
}

fn check(after: &WorkloadSpec) -> Result<(), String> {
    if after.replicas.is_some_and(|r| r < 0) {
        return Err("replicas can't be negative".into());
    }
    for c in &after.containers {
        if c.image.trim().is_empty() {
            return Err(format!("{}: the image can't be empty", c.name));
        }
        let mut seen = std::collections::BTreeSet::new();
        for v in &c.env {
            if v.name.trim().is_empty() {
                return Err(format!("{}: an env variable has no name", c.name));
            }
            if !seen.insert(v.name.as_str()) {
                return Err(format!("{}: {} is set twice", c.name, v.name));
            }
        }
    }
    Ok(())
}

/// One JSON patch with every change of the form, and a readable list of them.
pub fn patch_plan(kind: &ResourceKind, name: &str, namespace: Option<&str>, before: &WorkloadSpec, after: &WorkloadSpec) -> Result<Plan, String> {
    check(after)?;
    if before.containers.len() != after.containers.len() || before.containers.iter().zip(&after.containers).any(|(b, a)| b.name != a.name) {
        return Err("the containers changed: reload and try again".into());
    }
    let mut ops = Vec::new();
    let mut said = Vec::new();
    if let (Some(b), Some(a)) = (before.replicas, after.replicas)
        && a != b
    {
        ops.push(json!({ "op": "replace", "path": "/spec/replicas", "value": a }));
        said.push(format!("replicas {b} → {a}"));
    }
    for (i, (b, a)) in before.containers.iter().zip(&after.containers).enumerate() {
        let path = format!("/spec/template/spec/containers/{i}");
        let who = &a.name;
        if a.image.trim() != b.image {
            ops.push(json!({ "op": "replace", "path": format!("{path}/image"), "value": a.image.trim() }));
            said.push(format!("{who}: image {} → {}", b.image, a.image.trim()));
        }
        if a.pull_policy != b.pull_policy {
            ops.push(json!({ "op": "add", "path": format!("{path}/imagePullPolicy"), "value": a.pull_policy }));
            said.push(format!("{who}: imagePullPolicy {} → {}", show(&b.pull_policy), a.pull_policy));
        }
        if env_json(&a.env) != env_json(&b.env) {
            ops.push(json!({ "op": "add", "path": format!("{path}/env"), "value": env_json(&a.env) }));
            for v in &a.env {
                match b.env.iter().find(|o| o.name == v.name) {
                    None => said.push(format!("{who}: env {} added", v.name)),
                    Some(o) if o.value != v.value => said.push(format!("{who}: env {} changed", v.name)),
                    _ => {}
                }
            }
            for o in b.env.iter().filter(|o| !a.env.iter().any(|v| v.name == o.name)) {
                said.push(format!("{who}: env {} removed", o.name));
            }
        }
        let resources = resources_json(a);
        if resources != resources_json(b) {
            ops.push(json!({ "op": "add", "path": format!("{path}/resources"), "value": resources }));
            for (which, ba, aa) in [("requests", &b.requests, &a.requests), ("limits", &b.limits, &a.limits)] {
                for (what, bv, av) in [("cpu", &ba.cpu, &aa.cpu), ("memory", &ba.memory, &aa.memory)] {
                    if bv.trim() != av.trim() {
                        said.push(format!("{who}: {which}.{what} {} → {}", show(bv.trim()), show(av.trim())));
                    }
                }
            }
        }
    }
    if ops.is_empty() {
        return Err("nothing changed".into());
    }
    let target = format!("{}/{name}", kind.name);
    let patch = Value::Array(ops).to_string();
    let command = with_namespace(argv(&["kubectl", "patch", &target, "--type=json", "-p", &patch]), namespace);
    let question = format!("Change {target}?\n\n{}", said.join("\n"));
    Ok(Plan { title: format!("Change {target}"), argv: command, run: RunAs::Change, confirm: Some(question), origin: format!("Resources ▸ edit {target} (form)") })
}

/// `kubectl replace -f <file>`: the edited YAML becomes the object, like `kubectl edit`.
/// The file is written by the caller; `file` is its path where kubectl runs.
pub fn replace_plan(kind: &ResourceKind, name: &str, file: &str, original: &str, edited: &str) -> Result<Plan, String> {
    if original.trim_end() == edited.trim_end() {
        return Err("nothing changed".into());
    }
    let target = format!("{}/{name}", kind.name);
    let diff = line_diff(original, edited, 2);
    Ok(Plan {
        title: format!("Replace {target}"),
        argv: argv(&["kubectl", "replace", "-f", file]),
        run: RunAs::Change,
        confirm: Some(format!("Replace {target} with your YAML?\n\n{diff}")),
        origin: format!("Resources ▸ edit {target} (YAML)"),
    })
}

/// Drops what the cluster maintains itself (`status`, `metadata.managedFields`) from
/// `kubectl get -o yaml`, so the editor shows what someone would change.
pub fn strip_server_fields(yaml: &str) -> String {
    let mut out = Vec::new();
    let mut skip_deeper_than: Option<usize> = None;
    let mut in_metadata = false;
    for line in yaml.lines() {
        let indent = line.len() - line.trim_start().len();
        let blank = line.trim().is_empty();
        if let Some(level) = skip_deeper_than {
            // List items of a skipped key may sit at the key's own indent.
            if blank || indent > level || (indent == level && line.trim_start().starts_with("- ")) {
                continue;
            }
            skip_deeper_than = None;
        }
        if indent == 0 && !blank {
            in_metadata = line.starts_with("metadata:");
            if line.starts_with("status:") {
                skip_deeper_than = Some(0);
                continue;
            }
        }
        if in_metadata && indent == 2 && line.trim_start().starts_with("managedFields:") {
            skip_deeper_than = Some(2);
            continue;
        }
        out.push(line);
    }
    let mut text = out.join("\n");
    text.push('\n');
    text
}

/// A unified-style line diff (`-` removed, `+` added) with `context` lines around changes.
pub fn line_diff(before: &str, after: &str, context: usize) -> String {
    let a: Vec<&str> = before.lines().collect();
    let b: Vec<&str> = after.lines().collect();
    // Longest common subsequence, by table: YAML of one object is small.
    let mut lcs = vec![vec![0u32; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            lcs[i][j] = if a[i] == b[j] { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
        }
    }
    let mut lines: Vec<(char, &str)> = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && a[i] == b[j] {
            lines.push((' ', a[i]));
            i += 1;
            j += 1;
        } else if i < a.len() && (j == b.len() || lcs[i + 1][j] >= lcs[i][j + 1]) {
            lines.push(('-', a[i]));
            i += 1;
        } else {
            lines.push(('+', b[j]));
            j += 1;
        }
    }
    let near = |k: usize| lines.iter().enumerate().any(|(n, (c, _))| *c != ' ' && n.abs_diff(k) <= context);
    let mut out = Vec::new();
    let mut skipped = false;
    for (k, (c, line)) in lines.iter().enumerate() {
        if near(k) {
            if skipped && !out.is_empty() {
                out.push("…".to_string());
            }
            skipped = false;
            out.push(format!("{c} {line}"));
        } else {
            skipped = true;
        }
    }
    out.join("\n")
}

/// The command a plan runs, for messages.
pub fn command_of(plan: &Plan) -> String {
    shell_join(&plan.argv)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ops;

    const DEPLOYMENT: &str = r#"{"spec":{"replicas":2,"template":{"spec":{"containers":[
        {"name":"web","image":"nginx:1.25","imagePullPolicy":"IfNotPresent",
         "env":[{"name":"MODE","value":"prod"},{"name":"PASS","valueFrom":{"secretKeyRef":{"name":"db","key":"password"}}}],
         "resources":{"limits":{"memory":"256Mi","nvidia.com/gpu":"1"}}}]}}}}"#;

    #[test]
    fn form_reads_the_fields_and_patches_only_changes() {
        let kind = ops::kind("deployments").unwrap();
        let before = parse_spec(kind, DEPLOYMENT).unwrap();
        assert_eq!(before.replicas, Some(2));
        let web = &before.containers[0];
        assert_eq!(web.env[1].from.as_deref(), Some("secret db/password"));
        assert_eq!(web.limits.memory, "256Mi");

        assert_eq!(patch_plan(kind, "web", Some("shop"), &before, &before).unwrap_err(), "nothing changed");

        let mut after = before.clone();
        after.replicas = Some(3);
        let c = &mut after.containers[0];
        c.image = "nginx:1.27".into();
        c.env[0].value = Some("dev".into());
        c.requests.cpu = "100m".into();
        let plan = patch_plan(kind, "web", Some("shop"), &before, &after).unwrap();
        let patch: Value = serde_json::from_str(&plan.argv[5]).unwrap();
        let paths: Vec<&str> = patch.as_array().unwrap().iter().map(|op| op["path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["/spec/replicas", "/spec/template/spec/containers/0/image", "/spec/template/spec/containers/0/env", "/spec/template/spec/containers/0/resources"]);
        // The secret-backed variable and the GPU limit are kept as they were.
        assert_eq!(patch[2]["value"][1]["valueFrom"]["secretKeyRef"]["key"], "password");
        assert_eq!(patch[3]["value"]["limits"]["nvidia.com/gpu"], "1");
        assert_eq!(patch[3]["value"]["requests"]["cpu"], "100m");
        let question = plan.confirm.unwrap();
        assert!(question.contains("replicas 2 → 3"));
        assert!(question.contains("web: env MODE changed"));
        assert!(question.contains("web: requests.cpu (none) → 100m"));
        assert_eq!(plan.argv[plan.argv.len() - 2..], ["-n", "shop"]);
    }

    #[test]
    fn form_rejects_broken_input() {
        let kind = ops::kind("deployments").unwrap();
        let before = parse_spec(kind, DEPLOYMENT).unwrap();
        let mut after = before.clone();
        after.containers[0].env.push(EnvVar { name: "MODE".into(), value: Some("x".into()), from: None, raw: Value::Null });
        assert!(patch_plan(kind, "web", None, &before, &after).unwrap_err().contains("set twice"));
        let mut after = before.clone();
        after.containers[0].image = " ".into();
        assert!(patch_plan(kind, "web", None, &before, &after).is_err());
    }

    #[test]
    fn yaml_replace_shows_a_diff() {
        let kind = ops::kind("deployments").unwrap();
        let before = "a: 1\nb: 2\nc: 3\nd: 4\ne: 5\nf: 6\n";
        let after = "a: 1\nb: 2\nc: 30\nd: 4\ne: 5\nf: 6\n";
        let plan = replace_plan(kind, "web", "/tmp/web.yaml", before, after).unwrap();
        assert_eq!(command_of(&plan), "kubectl replace -f /tmp/web.yaml");
        assert!(plan.confirm.unwrap().ends_with("a: 1\n  b: 2\n- c: 3\n+ c: 30\n  d: 4\n  e: 5"));
        assert!(replace_plan(kind, "web", "/tmp/web.yaml", before, before).is_err());
    }

    #[test]
    fn editor_leaves_out_what_the_cluster_maintains() {
        let yaml = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  managedFields:\n  - manager: kubectl\n    operation: Update\n  name: web\ndata:\n  a: \"1\"\nstatus:\n  phase: Active\n";
        assert_eq!(strip_server_fields(yaml), "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: web\ndata:\n  a: \"1\"\n");
    }
}
