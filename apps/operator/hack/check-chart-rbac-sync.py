#!/usr/bin/env python3
"""
Diff the kubebuilder-generated RBAC rule sets against the Helm chart's
rendered output. Catches the "added a permission to config/rbac/role.yaml
but forgot to update the chart template" footgun, analogous to the
existing CRD sync check.

Compares rule SETS, not text — chart templates are allowed to group/split
or reorder rules. A rule is exploded into (apiGroup, resource, verb)
tuples (plus nonResourceURLs); the sets must be equal modulo ordering.

The chart's manager ClusterRole layers the metrics auth rules in
conditionally (under metrics.secure), so the source-side comparison is
role.yaml ∪ metrics_auth_role.yaml when --secure is on (default).

Run from repo root or pass --repo-root. Exits 1 on drift.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

try:
    import yaml  # PyYAML
except ImportError:
    print("error: PyYAML required. apt install python3-yaml / pip install pyyaml")
    sys.exit(2)

# (source_files, rendered_kind, rendered_name_suffix)
# rendered_name_suffix is appended to "<release>-operator" — see fullname helper.
CHECKS = [
    (["config/rbac/role.yaml", "config/rbac/metrics_auth_role.yaml"],
     "ClusterRole", "manager"),
    (["config/rbac/leader_election_role.yaml"],
     "Role", "leader-election"),
    (["config/rbac/workspace_admin_role.yaml"],
     "ClusterRole", "workspace-admin"),
    (["config/rbac/workspace_editor_role.yaml"],
     "ClusterRole", "workspace-editor"),
    (["config/rbac/workspace_viewer_role.yaml"],
     "ClusterRole", "workspace-viewer"),
]

RELEASE = "devhub"


def explode(rule: dict) -> set[tuple]:
    """Cartesian product of apiGroups × resources × verbs (+ nonResourceURLs)."""
    tuples: set[tuple] = set()
    verbs = tuple(sorted(rule.get("verbs", [])))
    for api in rule.get("apiGroups", [""]) or [""]:
        for res in rule.get("resources", []) or []:
            tuples.add(("r", api, res, verbs))
    for url in rule.get("nonResourceURLs", []) or []:
        tuples.add(("u", url, verbs))
    return tuples


def rule_set(docs: list[dict], kind: str, name_predicate) -> set[tuple]:
    """Find every matching doc of the given kind and union its rules."""
    out: set[tuple] = set()
    for d in docs:
        if not d or d.get("kind") != kind:
            continue
        if not name_predicate(d.get("metadata", {}).get("name", "")):
            continue
        for rule in d.get("rules", []) or []:
            out |= explode(rule)
    return out


def render_chart(repo: Path) -> list[dict]:
    cmd = [
        "helm", "template", RELEASE,
        str(repo / "packages/charts/devhub"),
        "--set", "operator.routing.baseDomain=apps.example.com",
        "--set", "operator.metrics.secure=true",
        "--set", "operator.rbac.aggregatedRoles.enabled=true",
        "--set", "operator.leaderElection.enabled=true",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        print("helm template failed:")
        print(proc.stderr)
        sys.exit(2)
    return list(yaml.safe_load_all(proc.stdout))


def load_source_rules(repo: Path, files: list[str]) -> set[tuple]:
    out: set[tuple] = set()
    for f in files:
        p = repo / "apps/operator" / f
        with p.open() as fh:
            for doc in yaml.safe_load_all(fh):
                if doc is None:
                    continue
                for rule in doc.get("rules", []) or []:
                    out |= explode(rule)
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo-root", default=".", type=Path)
    args = ap.parse_args()
    repo = args.repo_root.resolve()

    rendered = render_chart(repo)
    drift = False

    for source_files, kind, suffix in CHECKS:
        want = load_source_rules(repo, source_files)
        # rendered names start with "<release>-operator-" then the suffix
        # (e.g. devhub-operator-workspace-admin). The manager role drops
        # the suffix prefix and is just <release>-operator-manager.
        target = f"{RELEASE}-operator-{suffix}"
        got = rule_set(rendered, kind, lambda n, t=target: n == t)

        if not got:
            print(f"ERR  {kind}/{target}: not found in rendered chart")
            drift = True
            continue

        missing_in_chart = want - got
        extra_in_chart = got - want
        if missing_in_chart or extra_in_chart:
            drift = True
            print(f"ERR  {kind}/{target}: drift vs {', '.join(source_files)}")
            for t in sorted(missing_in_chart):
                print(f"  - missing in chart: {t}")
            for t in sorted(extra_in_chart):
                print(f"  + extra in chart:   {t}")
        else:
            print(f"OK   {kind}/{target}: {len(got)} rule-tuples match {', '.join(source_files)}")

    if drift:
        print("\n::error::Chart RBAC out of sync with apps/operator/config/rbac.")
        print("Run apps/operator/hack/check-chart-rbac-sync.py locally to inspect.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
