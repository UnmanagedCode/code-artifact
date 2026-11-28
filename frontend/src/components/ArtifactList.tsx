import { useEffect, useId, useReducer, useRef } from 'react';
import { ChevronRightIcon, InfoIcon, SearchIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AppStatusBadge } from '@/components/AppPanel';
import { cn } from '@/lib/utils';
import {
  MAX_QUERY, filterArtifacts, groupByProject, isGroupOpen, latestOf, openHref, overviewReducer, relativeTime, routeSearch, sessionText, type ArtifactRec,
} from '@/lib/artifacts';
import { readOverviewState, writeOverviewState } from '@/lib/overviewStorage';

const FOCUS_INSET = 'outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset';

export function ArtifactList({ artifacts, project, embedded, onOpenDetail }: {
  artifacts: ArtifactRec[];
  project: string | null;
  embedded: boolean;
  onOpenDetail: (id: string) => void;
}) {
  const [state, dispatch] = useReducer(overviewReducer, undefined, readOverviewState);
  useEffect(() => writeOverviewState(state), [state]);
  useEffect(() => { if (project !== null) dispatch({ type: 'arrive', project }); }, [project]);
  const inputId = useId();
  const listIdPrefix = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  if (artifacts.length === 0) {
    return (
      <Card className="p-6 text-sm text-muted-foreground">
        <p className="break-words">
          {project === null ? 'No artifacts yet.' : `No artifacts in project “${project}” yet.`} An agent publishes one with
          the <code className="font-mono">publish_artifact</code> tool.
        </p>
      </Card>
    );
  }

  const query = state.query.trim();
  const shown = filterArtifacts(artifacts, state.query);
  const setQuery = (q: string) => dispatch({ type: 'query', query: q });

  return (
    <div className="grid gap-3">
      <div className="relative">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Label htmlFor={inputId} className="sr-only">Filter artifacts</Label>
        <Input
          ref={inputRef}
          id={inputId}
          type="search"
          value={state.query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && state.query !== '') { e.preventDefault(); setQuery(''); } }}
          placeholder="Filter artifacts…"
          maxLength={MAX_QUERY}
          autoComplete="off"
          spellCheck={false}
          className="pl-8"
        />
      </div>
      {/* Always rendered at one line's height: a live region must exist before it speaks, and the list must not jump as filtering starts. */}
      <p role="status" className="min-h-4 text-xs text-muted-foreground">
        {query ? `${shown.length} of ${artifacts.length} artifacts` : null}
      </p>
      {query && shown.length === 0 ? (
        <Card className="min-w-0 flex-row flex-wrap items-center gap-3 p-4 text-sm">
          <p className="min-w-0 [overflow-wrap:anywhere]">No artifacts match “{query}”.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => { setQuery(''); inputRef.current?.focus(); }}>Clear filter</Button>
        </Card>
      ) : (
        <div className="grid gap-2">
          {groupByProject(shown).map(({ project: group, artifacts: rows }, i) => {
            const open = isGroupOpen(state, group);
            const listId = `${listIdPrefix}-${i}`;
            return (
              <section key={group} aria-label={group} className="min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs">
                <h2>
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={listId}
                    onClick={() => dispatch({ type: 'toggle', project: group })}
                    className={cn('flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm', FOCUS_INSET)}
                  >
                    <ChevronRightIcon aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
                    <span className="min-w-0 truncate font-semibold" title={group}>{group}</span>
                    <Badge variant="secondary">
                      {rows.length}
                      <span className="sr-only"> {rows.length === 1 ? 'artifact' : 'artifacts'}</span>
                    </Badge>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">{relativeTime(latestOf(rows[0]).publishedAt)}</span>
                  </button>
                </h2>
                <ul id={listId} hidden={!open} className="divide-y border-t">
                  {rows.map((a) => {
                    const v = latestOf(a);
                    const session = sessionText(v);
                    return (
                      <li key={a.id} className="flex min-w-0 items-center gap-1 pr-1">
                        <a
                          href={openHref(embedded, a)}
                          className={cn('flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-1.5', FOCUS_INSET)}
                        >
                          <span className="min-w-0 basis-full truncate text-sm font-medium sm:flex-1 sm:basis-0">{a.title}</span>
                          <span className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground sm:flex-nowrap">
                            <Badge variant="secondary">{a.kind}</Badge>
                            {a.app && <AppStatusBadge status={a.app.status} />}
                            <span className="shrink-0">v{v.n}</span>
                            <span className="shrink-0 whitespace-nowrap">{relativeTime(v.publishedAt)}</span>
                            <span className="min-w-0 max-w-full truncate sm:max-w-56" title={session}>{session}</span>
                          </span>
                        </a>
                        <Button asChild variant="ghost" size="icon-sm">
                          <a
                            href={routeSearch({ view: 'detail', id: a.id, project })}
                            onClick={(e) => { e.preventDefault(); onOpenDetail(a.id); }}
                            aria-label={`Details: ${a.title}`}
                            title="Versions and details"
                          >
                            <InfoIcon aria-hidden />
                          </a>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
