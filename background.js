// background.js — opens the side panel and runs the price-alert monitor.
import { checkAlerts } from "./tools.js";

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "price-watch") checkAlerts().catch(console.error);
});
