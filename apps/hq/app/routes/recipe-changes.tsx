import {
  RECIPE_TARGETS,
  recipeLineText,
  recipeYieldText,
  type Location,
  type RecipeChange,
  type RecipeChanges,
} from '@tably/domain';
import {
  Card,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@tably/ui';
import { Link } from 'react-router';
import { MenuTabs, PageHeader } from '../components/bits';
import { ListSearch } from '../components/list-search';
import { Pager } from '../components/pager';
import { QuerySelect } from '../components/sales-report-bar';
import { apiOrThrow } from '../lib/api.server';
import { timeIn } from '../lib/operations-report';
import { recipePath, TARGET_LABEL } from '../lib/recipes';
import { offsetOf } from '../lib/sales-report.server';
import { readLocationId } from '../lib/session.server';
import type { PageHandle } from './app-layout';
import type { Route } from './+types/recipe-changes';

export const meta: Route.MetaFunction = () => [{ title: 'Recipe changes · Tably HQ' }];
export const handle: PageHandle = { section: 'Menus', title: 'Recipe changes' };

export async function loader({ request, context }: Route.LoaderArgs) {
  const query = new URL(request.url).searchParams;
  const { locations } = await apiOrThrow<{ locations: Location[] }>(context, '/locations');
  const saved = await readLocationId(request);
  const location = locations.find((l) => l.id === saved) ?? locations[0];
  if (!location) throw new Response('Add a location first', { status: 404 });
  const kind = RECIPE_TARGETS.find((k) => k === query.get('kind')) ?? null;
  const q = query.get('q')?.trim() || null;
  const ask = new URLSearchParams({ offset: offsetOf(query) });
  if (kind) ask.set('kind', kind);
  if (q) ask.set('q', q);
  const changes = await apiOrThrow<RecipeChanges>(
    context,
    `/businesses/${location.businessId}/recipe-changes?${ask}`,
  );
  return { changes, kind, q };
}

/** At most this many ingredients in a row; the recipe itself has them all. */
const SHOWN = 6;

function What({ change: c }: { change: RecipeChange }) {
  const made = recipeYieldText(c);
  const lines = c.first
    ? c.lines.map((l) => recipeLineText(l).replace(' added,', ''))
    : c.lines.map(recipeLineText);
  const all = [...(made ? [made] : []), ...lines];
  if (all.length === 0)
    return (
      <span className="text-muted-foreground">
        {c.first ? 'Uses nothing' : 'Saved again, nothing changed'}
      </span>
    );
  return (
    <ul className="grid gap-0.5">
      {all.slice(0, SHOWN).map((text, i) => (
        <li key={i}>{text}</li>
      ))}
      {all.length > SHOWN ? (
        <li className="text-muted-foreground">and {all.length - SHOWN} more</li>
      ) : null}
    </ul>
  );
}

export default function RecipeChangesPage({ loaderData }: Route.ComponentProps) {
  const { changes, kind, q } = loaderData;
  return (
    <div className="grid gap-3">
      <PageHeader
        description="Every version of every recipe, latest first. A sale uses the recipe in force when it was paid."
        actions={
          <>
            <ListSearch id="recipes-search" label="Search recipes" placeholder="Recipe" />
            <QuerySelect
              key={`kind-${kind}`}
              id="recipes-kind"
              name="kind"
              label="Kind"
              value={kind ?? ''}
              options={[
                { value: '', label: 'All recipes' },
                ...RECIPE_TARGETS.map((k) => ({ value: k, label: `${TARGET_LABEL[k]}s` })),
              ]}
            />
          </>
        }
      />
      <MenuTabs />
      <Card className="overflow-hidden p-0">
        <Table aria-label="Recipe changes">
          <TableHeader>
            <TableRow>
              <TableHead>Saved</TableHead>
              <TableHead>Recipe</TableHead>
              <TableHead>What changed</TableHead>
              <TableHead>By</TableHead>
              <TableHead>In force from</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {changes.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-4 text-center text-muted-foreground">
                  {kind || q ? 'No recipe changes match these filters.' : 'No recipes yet.'}
                </TableCell>
              </TableRow>
            ) : null}
            {changes.rows.map((c) => (
              <TableRow key={c.id} className="align-top [&>td]:py-1">
                <TableCell className="whitespace-nowrap">
                  {timeIn(c.savedAt, changes.timezone)}
                </TableCell>
                <TableCell>
                  <Link
                    to={recipePath(c.kind, c.targetId)}
                    className="font-medium text-primary hover:underline"
                  >
                    {c.name}
                  </Link>
                  <span className="block text-body-sm text-muted-foreground">{c.context}</span>
                  {c.archived ? <StatusPill tone="neutral">Archived</StatusPill> : null}
                </TableCell>
                <TableCell>
                  {c.first ? (
                    <StatusPill tone="info" className="mb-0.5">
                      New recipe
                    </StatusPill>
                  ) : null}
                  <What change={c} />
                  {c.note ? (
                    <p className="mt-0.5 text-body-sm text-muted-foreground">“{c.note}”</p>
                  ) : null}
                </TableCell>
                <TableCell>{c.savedByName ?? '–'}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {timeIn(c.validFrom, changes.timezone)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      <Pager list={changes} shown={changes.rows.length} />
    </div>
  );
}
