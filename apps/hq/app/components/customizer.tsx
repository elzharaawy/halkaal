import {
  Button,
  ChoiceTrack,
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetTrigger,
  Swatch,
  SwatchGroup,
  Tooltip,
} from '@tably/ui';
import {
  FONTS,
  MAIN_THEME_COLORS,
  MORE_THEME_COLORS,
  SIDEBAR_PRESETS,
  THEME_COLORS,
  type FontChoice,
  type SidebarPreset,
  type ThemeColor,
} from '@tably/ui/look';
import { ChevronDown, Pencil, Settings2, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { DEFAULT_LOOK, type Look } from '../lib/look';
import { useLook } from '../lib/use-look';

const FONT_NAMES = Object.keys(FONTS) as FontChoice[];
const PRESETS = Object.keys(SIDEBAR_PRESETS) as SidebarPreset[];
const isPreset = (tone: Look['tone']): tone is SidebarPreset => tone in SIDEBAR_PRESETS;

function Section({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <section className={cn('grid gap-1', className)}>
      <h3 id={id} className="text-body font-medium">
        {title}
      </h3>
      {children(id)}
    </section>
  );
}

/** Six colours, and three more behind the pencil. */
function ThemeColors({ look, change }: Changing) {
  const further = (MORE_THEME_COLORS as readonly ThemeColor[]).includes(look.color);
  const [more, setMore] = useState(further);
  const swatch = (c: ThemeColor) => (
    <Swatch
      key={c}
      value={c}
      label={THEME_COLORS[c].label}
      color={THEME_COLORS[c][look.mode].primary}
      checkColor={THEME_COLORS[c][look.mode].onPrimary}
    />
  );
  return (
    <SwatchGroup
      label="Theme color"
      value={look.color}
      onChange={(color) => change({ color })}
      className="grid gap-1"
    >
      <div className="flex flex-wrap items-center gap-1">
        {MAIN_THEME_COLORS.map(swatch)}
        <Button
          variant="outline"
          size="icon"
          aria-label="More theme colors"
          aria-expanded={more}
          onClick={() => setMore(!more)}
          className={cn(further && 'border-primary')}
        >
          <Pencil aria-hidden />
        </Button>
      </div>
      {more ? <div className="flex items-center gap-1">{MORE_THEME_COLORS.map(swatch)}</div> : null}
    </SwatchGroup>
  );
}

/** The custom sidebar's colour: its name and value, and six to choose from. */
function SidebarColor({ preset, look, change }: Changing & { preset: SidebarPreset }) {
  const [open, setOpen] = useState(true);
  const panel = useId();
  const chosen = SIDEBAR_PRESETS[preset];
  return (
    <>
      <Button
        variant="outline"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={() => setOpen(!open)}
        className="justify-start px-1"
      >
        <span
          aria-hidden
          style={{ backgroundColor: chosen[look.mode].surface }}
          className="h-2.5 w-3 rounded-sm border"
        />
        <span className="flex-1 text-left">
          {chosen.label} · {chosen[look.mode].surface}
        </span>
        <ChevronDown
          aria-hidden
          className={cn('text-muted-foreground transition-transform', open && 'rotate-180')}
        />
      </Button>
      {open ? (
        <div id={panel} className="grid gap-1 rounded-lg border p-1">
          <div className="flex items-center justify-between">
            <span className="text-caption text-muted-foreground">Choose a sidebar color</span>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Close the sidebar colors"
              onClick={() => setOpen(false)}
              className="size-3"
            >
              <X aria-hidden />
            </Button>
          </div>
          <SwatchGroup
            label="Sidebar color"
            value={preset}
            onChange={(tone) => change({ tone })}
            className="flex justify-between"
          >
            {PRESETS.map((p) => (
              <Swatch
                key={p}
                value={p}
                size="sm"
                label={SIDEBAR_PRESETS[p].label}
                color={SIDEBAR_PRESETS[p][look.mode].surface}
                checkColor={SIDEBAR_PRESETS[p][look.mode].text}
              />
            ))}
          </SwatchGroup>
        </div>
      ) : null}
    </>
  );
}

interface Changing {
  look: Look;
  change: (part: Partial<Look>) => void;
}

function Choices({ look, change }: Changing) {
  const font = useId();
  const custom = isPreset(look.tone) ? look.tone : null;
  const dark = look.mode === 'dark';
  return (
    <div className="grid gap-2">
      <Section title="Theme mode">
        {(id) => (
          <ChoiceTrack
            labelledBy={id}
            value={look.mode}
            options={[
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
            onChange={(mode) => change({ mode })}
          />
        )}
      </Section>
      <Section title="Theme color">{() => <ThemeColors look={look} change={change} />}</Section>
      <Section title="Sidebar">
        {(id) => (
          <>
            <ChoiceTrack
              labelledBy={id}
              value={custom ? 'custom' : (look.tone as 'light' | 'dark')}
              options={[
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
                { value: 'custom', label: 'Custom' },
              ]}
              onChange={(tone) => change({ tone: tone === 'custom' ? 'blue' : tone })}
            />
            {custom ? <SidebarColor preset={custom} look={look} change={change} /> : null}
          </>
        )}
      </Section>
      <Section title="Topbar">
        {(id) => (
          <>
            <ChoiceTrack
              labelledBy={id}
              value={look.topbar}
              options={[
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
                { value: 'transparent', label: 'Transparent' },
              ]}
              onChange={(topbar) => change({ topbar })}
            />
            {dark ? (
              <p className="text-caption text-muted-foreground">
                In the dark theme, Light is the theme’s own grey and Dark is almost black.
              </p>
            ) : null}
          </>
        )}
      </Section>
      {/* Left out where the page is no wider than the box, or the sidebar is a menu: it would change nothing. */}
      <Section
        title="Layout"
        className={look.sidebar === 'collapsed' ? 'max-[1096px]:hidden' : 'max-[1280px]:hidden'}
      >
        {(id) => (
          <ChoiceTrack
            labelledBy={id}
            value={look.layout}
            options={[
              { value: 'full', label: 'Full Width' },
              { value: 'boxed', label: 'Boxed' },
            ]}
            onChange={(layout) => change({ layout })}
          />
        )}
      </Section>
      <Section title="Sidebar style" className="max-lg:hidden">
        {(id) => (
          <ChoiceTrack
            labelledBy={id}
            value={look.sidebar}
            options={[
              { value: 'expanded', label: 'Expanded' },
              { value: 'collapsed', label: 'Collapsed' },
            ]}
            onChange={(sidebar) => change({ sidebar })}
          />
        )}
      </Section>
      <Section title="Border radius">
        {(id) => (
          <ChoiceTrack
            labelledBy={id}
            value={look.radius}
            options={[
              { value: 'sharp', label: 'Sharp' },
              { value: 'medium', label: 'Medium' },
              { value: 'rounded', label: 'Rounded' },
            ]}
            onChange={(radius) => change({ radius })}
          />
        )}
      </Section>
      <div className="grid gap-0.5">
        <label htmlFor={font} className="text-body-sm font-medium">
          Font family
        </label>
        <Select value={look.font} onValueChange={(f) => change({ font: f as FontChoice })}>
          <SelectTrigger id={font} className="h-5">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FONT_NAMES.map((f) => (
              <SelectItem key={f} value={f} style={{ fontFamily: FONTS[f].family }}>
                {FONTS[f].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/** The top bar's button and its drawer: how HQ looks for this person, seen at once and kept in a cookie (`lib/look.ts`). */
export function TemplateCustomizer() {
  const [look, change] = useLook();
  const [resets, setResets] = useState(0);
  return (
    <Sheet>
      <Tooltip label="Template Customizer">
        <SheetTrigger asChild>
          <Button variant="outline" size="icon" aria-label="Template Customizer">
            <Settings2 className="!size-2.25" aria-hidden />
          </Button>
        </SheetTrigger>
      </Tooltip>
      <SheetContent
        title="Template Customizer"
        description="Adjust how your HQ portal looks."
        className="w-[min(100%,384px)] print:hidden"
        footer={
          <>
            <Button
              variant="outline"
              className="w-full"
              onClick={() => {
                change(DEFAULT_LOOK);
                setResets(resets + 1);
              }}
            >
              Reset to Default
            </Button>
            <span role="status" className="sr-only">
              {resets ? 'The default look is back.' : ''}
            </span>
          </>
        }
      >
        {/* A reset closes the extra colors as well. */}
        <Choices key={resets} look={look} change={change} />
      </SheetContent>
    </Sheet>
  );
}
