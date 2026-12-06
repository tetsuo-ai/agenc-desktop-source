import { useState, type ReactNode } from "react";
import { settingAttrs, settingRows } from "../../settingsSearch.js";
import { TelegramAgentsDialog } from "./TelegramAgentsDialog.js";
import telegramMark from "./assets/telegram-mark.svg";

/** Settings > Connections > Telegram agents, for the settings search (settingsSearch.ts). */
export const TELEGRAM_ROWS = settingRows("connections", {
  telegram: { name: "Telegram agents", desc: "Give each agent its own role, project and private Telegram account.", also: ["bot"] },
});

/** Settings stays a launch surface; account setup has its own bounded dialog. */
export function TelegramSettings({ projectCwd, onOpenSettings }: { projectCwd: string | null; onOpenSettings?: () => void }): ReactNode {
  const [open, setOpen] = useState(false);
  const row = TELEGRAM_ROWS.telegram;
  return <div className="connections-card connections-telegram" {...settingAttrs(row)}>
    <div className="connections-row"><div><span>{row.name}</span><p>{row.desc}</p></div>
      <button type="button" onClick={() => setOpen(true)}>Manage agents</button></div>
    {open && <TelegramAgentsDialog projectCwd={projectCwd} onClose={() => setOpen(false)} onOpenSettings={onOpenSettings} />}
  </div>;
}
export function TelegramMark({ size = 32 }: { size?: number }): ReactNode {
  return <img src={telegramMark} width={size} height={size} alt="" className="telegram-mark" />;
}
