// The chat look keeps a selected row open. The legacy picker closes on selection.
const activeAgentMark = 'document.querySelector(".session-item.active .session-agent-mark")';

export async function openAgentList(cdp) {
  const picker = await cdp.waitFor(`return document.querySelector(".agent-pill") ? "agent pill"
    : document.querySelector(".composer .mep-pill") ? "one picker" : false;`, "the agent picker");
  if (picker === "agent pill") {
    await cdp.evaluate('document.querySelector(".agent-pill").click()');
    await cdp.waitFor('return !!document.querySelector(".agent-menu")', "the agent list");
  } else {
    await cdp.evaluate('document.querySelector(".composer .mep-pill").click()');
    await cdp.waitFor(`const button = [...document.querySelectorAll(".mep-row-main")].find(b => b.querySelector(".mep-row-label")?.textContent === "Agent");
      button?.click(); return !!button;`, "the Agent row");
    await cdp.waitFor('return !!document.querySelector(".mep-submenu .agent-sub-item")', "the agent list");
  }
  return picker;
}

export async function pickAgent(cdp, label, onList) {
  const picker = await openAgentList(cdp);
  const name = JSON.stringify(label);
  await onList?.(picker);
  const target = picker === "one picker"
    ? `[...document.querySelectorAll(".mep-submenu .agent-sub-item")].find(b => b.innerText.trim() === ${name})`
    : `[...document.querySelectorAll(".agent-row")].find(b => b.querySelector(".agent-row-name")?.textContent === ${name})`;
  await cdp.waitFor(`const item = (${target}); item?.click(); return !!item;`, label + " in the agent list");
  await cdp.waitFor(`const mark = ${activeAgentMark};
    return !document.querySelector(".agent-menu, .mep-submenu .agent-sub-item") &&
      (${label === "AgenC" ? '!document.querySelector(".outside-model-pill")' : `!!document.querySelector(".outside-model-pill") &&
        (mark?.getAttribute("aria-label") === ${name} || mark?.title === ${JSON.stringify("With " + label)})`});`, "a chat with " + label);
  return picker;
}

export async function chooseOption(cdp, row, title) {
  await cdp.evaluate('if (!document.querySelector(".outside-model-menu")) document.querySelector(".outside-model-pill").click()');
  const rowLabel = JSON.stringify(row === "model" ? "Model" : "Effort");
  await cdp.waitFor(`const found = [...document.querySelectorAll(".outside-model-menu .mep-row-main")].find(b => b.querySelector(".mep-row-label")?.textContent === ${rowLabel});
    found?.click(); return !!found;`, row + " row");
  const items = 'document.querySelectorAll(".outside-model-submenu .mep-sub-item")';
  const titles = Array.isArray(title) ? title : [title];
  const target = `[...${items}].find(b => ${JSON.stringify(titles)}.includes(b.querySelector(".mep-sub-title")?.textContent))`;
  await cdp.waitFor(`return !!(${target});`, titles.join(" or ") + " in the " + row + " list");
  const labels = await cdp.evaluate(`return [...${items}].map(b => b.innerText.trim());`);
  await cdp.evaluate(`(${target}).click()`);
  await cdp.waitFor(`return !document.querySelector(".outside-model-menu") || (${target})?.getAttribute("aria-checked") === "true";`, titles.join(" or ") + " selected");
  await cdp.evaluate('if (document.querySelector(".outside-model-menu")) document.querySelector(".outside-model-pill").click()');
  await cdp.waitFor('return !document.querySelector(".outside-model-menu")', "the picker to close");
  return labels;
}

export async function openCli(cdp, label) {
  return cdp.waitFor(`const button = [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === ${JSON.stringify("Open in " + label)})
      ?? document.querySelector(".outside-open-cli");
    if (!button || button.disabled) return false;
    const name = button.getAttribute("aria-label") ?? button.innerText.trim();
    button.click(); return name;`, "Open in " + label);
}
