// Tiny remark plugin that rewrites fenced ```mermaid blocks into
// <pre class="mermaid"> nodes so the client-side mermaid runtime (in
// src/components/MermaidInit.astro) can render them. Hand-rolled
// instead of using rehype-mermaid because that pulls in playwright at
// module load even with the no-browser strategy, which would add a few
// hundred MB to the docs build for no benefit.
export function remarkMermaid() {
  return (tree) => {
    walk(tree, (node, parent, index) => {
      if (node.type !== "code" || node.lang !== "mermaid") return;
      parent.children[index] = {
        type: "html",
        // Escape only ampersands and angle brackets — mermaid source is
        // otherwise text. Whitespace and quotes pass through as-is.
        value: `<pre class="mermaid">${escape(node.value)}</pre>`,
      };
    });
  };
}

function walk(node, visit, parent, index) {
  if (parent && typeof index === "number") visit(node, parent, index);
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      walk(node.children[i], visit, node, i);
    }
  }
}

function escape(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
