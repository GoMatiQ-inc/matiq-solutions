window.matiqIcon = function (kind) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  if (kind === "launcher") {
    for (const y of [5, 12, 19])
      for (const x of [5, 12, 19]) {
        const dot = document.createElementNS(ns, "rect");
        for (const [a, v] of Object.entries({
          x: x - 1.25,
          y: y - 1.25,
          width: 2.5,
          height: 2.5,
          rx: 0.6,
        }))
          dot.setAttribute(a, v);
        svg.append(dot);
      }
    return svg;
  }

  const paths = {
    voice: "M4 10v4m4-8v12m4-15v18m4-15v12m4-8v4",
    companion:
      "M8 5H6a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h2v3l4-3h6a3 3 0 0 0 3-3v-2M15 2l1.4 4.6L21 8l-4.6 1.4L15 14l-1.4-4.6L9 8l4.6-1.4Z",
    schema:
      "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
    guides:
      "M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21V5.5Zm0 13.5A2.5 2.5 0 0 1 6.5 16.5H20",
    walkthru:
      "M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21V5.5Zm0 13.5A2.5 2.5 0 0 1 6.5 16.5H20",
    canvas:
      "M12 3 3 8l9 5 9-5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5",
    home:
      "M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z",
    marketplace:
      "M6 7h12l1 13H5L6 7Zm3 0V6a3 3 0 0 1 6 0v1",
    updates:
      "M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
    sidebar:
      "M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5Zm5-2v18",
    sun:
      "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-5v2m0 14v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M3 12h2m14 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41",
    moon:
      "M20 14.5A8 8 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5Z",
    monitor:
      "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5Zm5 16h8m-4-4v4",
    settings:
      "M9.5 3h5l.6 2.5 2 .9 2.3-.8 2.5 4.3-1.8 1.8v2.6l1.8 1.8-2.5 4.3-2.3-.8-2 .9-.6 2.5h-5l-.6-2.5-2-.9-2.3.8-2.5-4.3 1.8-1.8v-2.6L1.7 9.9l2.5-4.3 2.3.8 2-.9L9.5 3Z",
  };

  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", paths[kind] || paths.home);
  for (const [a, v] of Object.entries({
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.6,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }))
    p.setAttribute(a, v);
  svg.append(p);

  if (kind === "settings") {
    const c = document.createElementNS(ns, "circle");
    for (const [a, v] of Object.entries({
      cx: 12,
      cy: 12,
      r: 3,
      fill: "none",
      stroke: "currentColor",
      "stroke-width": 1.6,
    }))
      c.setAttribute(a, v);
    svg.append(c);
  }
  return svg;
};
