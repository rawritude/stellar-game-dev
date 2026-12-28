/** Browser notifications for a game left open in a background tab. Off until the player turns them on. */
const KEY = 'hex_dagger_alerts';

export type AlertState = 'on' | 'off' | 'blocked' | 'unsupported';

export function alertState(): AlertState {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  try {
    return Notification.permission === 'granted' && localStorage.getItem(KEY) === '1' ? 'on' : 'off';
  } catch {
    return 'off';
  }
}

/** Shows a notification. Returns false where the browser refuses, as Chrome on Android does. */
export function notify(body: string, tag: string): boolean {
  try {
    const n = new Notification('HEX & DAGGER', { body, tag });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

/** Call from a click: browsers only ask for permission after one. */
export async function toggleAlerts(): Promise<AlertState> {
  const now = alertState();
  if (now === 'blocked' || now === 'unsupported') return now;
  try {
    if (now === 'on') {
      localStorage.removeItem(KEY);
      return 'off';
    }
    if ((await Notification.requestPermission()) !== 'granted') return alertState();
    if (!notify('Alerts are on. You will hear about sieges, arrivals and full storage.', 'alerts-on')) return 'unsupported';
    localStorage.setItem(KEY, '1');
  } catch {
    return 'unsupported';
  }
  return alertState();
}
