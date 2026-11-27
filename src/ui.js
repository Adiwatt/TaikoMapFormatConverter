export const byId = (id) => document.getElementById(id);

export function element(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined) continue;
    if (key === 'text') node.textContent = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

export function downloadFile(file, link) {
  const href = URL.createObjectURL(
    new Blob([file.bytes], { type: 'application/octet-stream' }),
  );
  const anchor = link ?? document.createElement('a');
  anchor.href = href;
  anchor.download = file.name;
  anchor.click();
  if (!link) setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

export const allowPaint = () =>
  new Promise((resolve) => setTimeout(resolve, 0));
