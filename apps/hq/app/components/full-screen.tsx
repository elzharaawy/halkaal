import { Button, Tooltip } from '@tably/ui';
import { Maximize, Minimize } from 'lucide-react';
import { useSyncExternalStore } from 'react';

const watch = (changed: () => void) => {
  document.addEventListener('fullscreenchange', changed);
  return () => document.removeEventListener('fullscreenchange', changed);
};
const never = () => () => undefined;

/** Full screen, on and off. It shows what the browser says, so Esc changes it too; gone where the browser has none. */
export function FullScreenButton() {
  const on = useSyncExternalStore(
    watch,
    () => document.fullscreenElement !== null,
    () => false,
  );
  // Nearly every browser has it, so the server draws it and nothing moves once the page is live.
  const supported = useSyncExternalStore(
    never,
    () => document.fullscreenEnabled === true,
    () => true,
  );
  if (!supported) return null;
  const label = on ? 'Exit full screen' : 'Enter full screen';
  const toggle = () =>
    (on ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(
      // The browser said no (it asks for a click, or the window is closing): the button still shows how things are.
      () => undefined,
    );
  return (
    <Tooltip label={label}>
      <Button variant="outline" size="icon" aria-label={label} onClick={() => void toggle()}>
        {on ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
      </Button>
    </Tooltip>
  );
}
