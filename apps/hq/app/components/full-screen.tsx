import { Button, Tooltip } from '@tably/ui';
import { Maximize, Minimize } from 'lucide-react';
import { useSyncExternalStore } from 'react';

const watch = (changed: () => void) => {
  document.addEventListener('fullscreenchange', changed);
  return () => document.removeEventListener('fullscreenchange', changed);
};
const never = () => () => undefined;

/** Full screen as the browser says it is, so Esc changes it too. */
export function useFullScreen() {
  /** What is shown in full screen: the whole page, or one part of it. */
  const element = useSyncExternalStore(
    watch,
    () => document.fullscreenElement,
    () => null,
  );
  const on = element !== null;
  // Nearly every browser has it, so the server draws it and nothing moves once the page is live.
  const supported = useSyncExternalStore(
    never,
    () => document.fullscreenEnabled === true,
    () => true,
  );
  /** On for one part of the page, or for all of it; off when it is on. */
  const toggle = (part?: HTMLElement | null) =>
    void (
      on ? document.exitFullscreen() : (part ?? document.documentElement).requestFullscreen()
    ).catch(
      // The browser said no (it asks for a click, or the window is closing): the button still shows how things are.
      () => undefined,
    );
  return { on, element, supported, toggle };
}

/** Full screen, on and off; gone where the browser has none. */
export function FullScreenButton() {
  const { on, supported, toggle } = useFullScreen();
  if (!supported) return null;
  const label = on ? 'Exit full screen' : 'Enter full screen';
  return (
    <Tooltip label={label}>
      <Button variant="outline" size="icon" aria-label={label} onClick={() => toggle()}>
        {on ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
      </Button>
    </Tooltip>
  );
}
