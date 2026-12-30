import {
  getPaseoClient,
  useHosts,
  useRpc,
  useTranslation,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { direct } from "../shared/direct";
import { directSession } from "./direct";
import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  fleet,
  type FleetHost,
  type FleetJob,
  type FleetResult,
  type FleetRequest,
  type Endpoint,
  type FleetRow,
} from "../shared/fleet";
import { messages } from "./messages";
import {
  wrap,
  plan,
  toggle,
  distinctHosts,
  displayName,
  clientOnly,
  type Mode,
} from "./plan";

const line = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "center",
  gap: 8,
} as const;
const modes = ["oneWay", "pair", "group"] as const;
const systems = { windows: "Windows", macos: "macOS", linux: "Linux" } as const;

type Props = Pick<PluginScreenProps, "host" | "theme" | "layout"> & {
  top: () => void;
  foreground: boolean;
  locked: { current: boolean };
  block: (busy: boolean) => void;
  verify: () => Promise<void>;
  valid: () => boolean;
};
export function Fleet({
  host,
  theme,
  layout,
  top,
  foreground,
  locked,
  block,
  verify,
  valid,
}: Props) {
  const { t } = useTranslation(messages),
    known = useHosts(),
    call = useRpc(fleet),
    codec = useRpc(direct),
    c = theme.colors;
  const hostsRef = useRef(known),
    rpc = useRef(call),
    codecRef = useRef(codec);
  const session = useRef<ReturnType<typeof directSession> | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    hostsRef.current = known;
    codecRef.current = codec;
    rpc.current = call;
  });
  useLayoutEffect(() => {
    if (!foreground) return;
    const client = directSession(
      () => hostsRef.current,
      getPaseoClient,
      async (input) => {
        if (input.op === "nonce") await verify();
        return codecRef.current(input);
      },
    );
    session.current = client;
    return () => {
      client.dispose();
      session.current = undefined;
    };
  }, [foreground]);
  async function execute(input: FleetRequest) {
    if (!valid()) throw Error();
    if (input.op === "start" || input.op === "preview") await verify();
    if (!valid()) throw Error();
    return foreground ? session.current!.execute(input) : rpc.current(input);
  }
  const [hosts, setHosts] = useState<FleetHost[]>(),
    [mode, setMode] = useState<Mode>("oneWay"),
    [sources, setSources] = useState<string[]>([]),
    [targets, setTargets] = useState<string[]>([]),
    [settings, configure] = useState(new Map<string, Endpoint>()),
    [spaces, setSpaces] = useState(
      new Map<string, NonNullable<FleetResult["spaces"]>>(),
    ),
    [preview, show] = useState<FleetResult>(),
    [selected, select] = useState<string[]>([]),
    [review, ask] = useState(false),
    [busy, wait] = useState<FleetRequest["op"]>(),
    [failure, fail] = useState<FleetResult>(),
    [jobs, report] = useState<FleetJob[]>([]),
    [pollError, warn] = useState(false),
    [expanded, expand] = useState<string[]>([]),
    [history, showHistory] = useState(false),
    [revision, refresh] = useState(0);
  const generation = useRef(0),
    lock = useRef(false),
    poll = useRef(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const current = ++poll.current;
    async function tick() {
      let delay = 2500;
      try {
        const r = await execute({ op: "jobs" });
        if (current !== poll.current) return;
        if (!r.jobs || r.error) throw Error();
        if (
          !r.jobs.some(
            (j) => j.status === "running" || j.status === "cancelling",
          )
        )
          delay = 15000;
        report(r.jobs);
        warn(false);
      } catch {
        if (current === poll.current) warn(true);
      }
      if (current === poll.current) timer = setTimeout(tick, delay);
    }
    void tick();
    return () => {
      poll.current++;
      clearTimeout(timer);
    };
  }, [revision]);
  function edit() {
    session.current?.revoke();
    expand([]);
    show(undefined);
    ask(false);
    select([]);
    fail(undefined);
    top();
  }
  async function request(input: FleetRequest) {
    if (!valid() || lock.current || (locked.current && input.op !== "cancel"))
      return;
    locked.current = true;
    block(true);
    lock.current = true;
    let running = active;
    const current = ++generation.current;
    wait(input.op);
    if (input.op === "preview") edit();
    fail(undefined);
    try {
      const r = await execute(input);
      if (current !== generation.current) return;
      if (r.error) {
        fail(r);
        return;
      }
      switch (input.op) {
        case "hosts": {
          const list = distinctHosts(r.hosts ?? []).map((h) => ({
            ...h,
            label: displayName(h.label, h.serverId ?? "—"),
          }));
          setHosts(list);
          const eligible = (id: string) =>
            list.some((h) => h.online && h.serverId === id);
          setSources((prev) =>
            hosts
              ? prev.filter(eligible)
              : list.flatMap((h) =>
                  h.local && h.online && h.serverId ? [h.serverId] : [],
                ),
          );
          setTargets((prev) => prev.filter(eligible));
          setSpaces(new Map());
          configure(new Map());
          break;
        }
        case "spaces":
          setSpaces((prev) =>
            new Map(prev).set(input.serverId, r.spaces ?? []),
          );
          break;
        case "preview":
          expand([]);
          showHistory(false);
          show(r);
          ask(false);
          select([]);
          top();
          break;
        case "start":
        case "cancel": {
          if (input.op === "start") edit();
          if (r.job) {
            const job = r.job;
            running = job.status === "running" || job.status === "cancelling";
            report((prev) => [
              job,
              ...prev.filter((j) => j.jobId !== job.jobId),
            ]);
            expand(job.steps.length <= 5 ? [job.jobId] : []);
          }

          break;
        }
      }
    } catch {
      if (current === generation.current) {
        if (input.op === "start") edit();
        fail({});
      }
    } finally {
      if (current === generation.current) {
        if (input.op === "start" || input.op === "cancel") {
          poll.current++;
          refresh((x) => x + 1);
        }
        lock.current = false;
        locked.current = running;
        block(running);
        wait(undefined);
      }
    }
  }
  useEffect(() => {
    void request({ op: "hosts" });
    return () => {
      generation.current++;
      locked.current = false;
      lock.current = false;
    };
  }, []);
  const one = mode === "oneWay",
    list = hosts ?? [],
    extra = foreground ? [] : clientOnly(known, list, host.id);
  const route = plan(mode, sources, targets, list, settings);
  const rows = preview?.rows ?? [],
    ids = rows.flatMap((x) => (x.actionId ? [x.actionId] : []));
  const chosen = new Set(selected);
  const card = {
    padding: 14,
    borderRadius: 14,
    backgroundColor: c.surface1,
    gap: 9,
    minWidth: 0,
  } as const;
  const grid = { ...line, alignItems: "stretch" } as const;
  const tile = {
    ...card,
    flexBasis: layout.compact ? "100%" : 320,
    flexGrow: 1,
    maxWidth: "100%",
  } as const;
  function label(value: string, strong = false) {
    return (
      <Text
        style={{
          color: c.foreground,
          fontWeight: strong ? "600" : "400",
          fontSize: strong ? 16 : 14,
          opacity: strong ? 1 : 0.85,
          flexShrink: 1,
          maxWidth: "100%",
        }}
      >
        {value}
      </Text>
    );
  }
  function button(
    title: string,
    onPress: () => void,
    primary = false,
    disabled = false,
  ) {
    const off = !!busy || disabled;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: off }}
        disabled={off}
        onPress={() => {
          if (valid() && !lock.current && !off) onPress();
        }}
        style={({ pressed }) => ({
          minHeight: 44,
          maxWidth: "100%",
          justifyContent: "center",
          borderRadius: 10,
          paddingHorizontal: 13,
          paddingVertical: 9,
          backgroundColor: primary ? c.accent : c.surface0,
          borderWidth: 1,
          borderColor: primary ? c.accent : c.surface1,
          opacity: off ? 0.45 : pressed ? 0.7 : 1,
        })}
      >
        <Text
          style={{
            fontWeight: "600",
            color: primary ? c.accentForeground : c.foreground,
          }}
        >
          {title}
        </Text>
      </Pressable>
    );
  }
  function name(id: string) {
    const h = list.find((x) => x.serverId === id);
    return wrap(h?.label && h.label !== id ? h.label + " · " + id : id);
  }
  function describe(row: FleetRow) {
    return (
      <>
        {label(wrap(row.id) + "  " + wrap(row.version ?? ""), true)}
        {label(name(row.from) + " → " + name(row.to))}
        {!!row.source && label(wrap(row.source))}
      </>
    );
  }
  function scan() {
    if (route) void request({ op: "preview", ...route });
  }
  function machine(h: FleetHost, index: number) {
    const id = h.serverId,
      a = !!id && sources.includes(id),
      b = !!id && targets.includes(id);
    const config = id ? settings.get(id) : undefined,
      options = id ? spaces.get(id) : undefined;
    function update(change: Partial<Endpoint>) {
      session.current?.revoke();
      if (id)
        configure((prev) =>
          new Map(prev).set(id, { ...config, ...change, serverId: id }),
        );
    }
    return (
      <View style={tile} key={id ?? index}>
        {label(
          (h.local ? t("here") + " · " : "") +
            wrap(h.label || id || t("unknown")),
          true,
        )}
        {id && id !== h.label && label(wrap(id))}
        {label(
          t(
            h.status === "disabled"
              ? "hostDisabled"
              : h.online && id
                ? "online"
                : "offline",
          ),
        )}
        {id && h.online && (
          <>
            <View style={line}>
              {button(
                (a ? "✓ " : "") + t(one ? "sourceRole" : "member"),
                () => {
                  session.current?.revoke();
                  setSources(toggle(sources, id));
                  if (b) setTargets(toggle(targets, id));
                },
                a,
                mode === "pair" && !a && sources.length >= 2,
              )}
              {one &&
                button(
                  (b ? "✓ " : "") + t("targetRole"),
                  () => {
                    session.current?.revoke();
                    setTargets(toggle(targets, id));
                    if (a) setSources(toggle(sources, id));
                  },
                  b,
                )}
            </View>
            {!h.local && (a || b) && (
              <>
                {label(t("platform"))}
                <View style={line}>
                  {(Object.keys(systems) as (keyof typeof systems)[]).map(
                    (platform) => (
                      <View key={platform} style={{ maxWidth: "100%" }}>
                        {button(
                          systems[platform],
                          () => update({ platform }),
                          config?.platform === platform,
                        )}
                      </View>
                    ),
                  )}
                </View>
                {!options?.length ? (
                  <>
                    {options && label(t("none"))}
                    {button(t("spaces"), () =>
                      request({ op: "spaces", serverId: id }),
                    )}
                  </>
                ) : (
                  <>
                    {label(t("workspace"))}
                    {options.map((w) => (
                      <View key={w.key}>
                        {button(
                          wrap(
                            displayName(w.label, w.key) === w.key
                              ? w.key
                              : w.label + " · " + w.key,
                          ),
                          () => update({ workspaceId: w.key }),
                          config?.workspaceId === w.key,
                        )}
                      </View>
                    ))}
                  </>
                )}
              </>
            )}
          </>
        )}
      </View>
    );
  }
  const active = jobs.some(
    (j) => j.status === "running" || j.status === "cancelling",
  );
  useLayoutEffect(() => {
    const hold = !!busy || active || lock.current;
    locked.current = hold;
    block(hold);
  }, [busy, active, block, locked]);
  const error = failure?.error;
  const notice = (
    <>
      {busy &&
        label(
          t(
            busy === "preview"
              ? "previewing"
              : busy === "start"
                ? "starting"
                : "loading",
          ),
          true,
        )}
      {failure &&
        label(
          (failure.serverId ? name(failure.serverId) + " · " : "") +
            t(
              !error
                ? "interrupted"
                : error === "invalid"
                  ? "invalidPlan"
                  : error,
            ),
          true,
        )}
    </>
  );
  const actions = (
    <View style={line}>
      {button(t("editPlan"), edit)}
      {!review && (
        <>
          {button(t("all"), () => select(ids), false, !ids.length)}
          {button(t("clear"), () => select([]), false, !selected.length)}
          {button(
            t("reviewPlan") + " · " + selected.length,
            () => {
              ask(true);
              top();
            },
            true,
            !selected.length ||
              selected.length > 500 ||
              !preview?.token ||
              active,
          )}
        </>
      )}
      {review && button(t("cancel"), () => ask(false))}
      {button(t("retry"), scan, false, !route)}
    </View>
  );
  return (
    <>
      {label(t(foreground ? "directHelp" : "managerHelp"))}
      {pollError && label(t("pollError"))}
      {!!jobs.length && (
        <View style={{ gap: 8 }}>
          <View style={line}>
            {label(t(foreground ? "directJobs" : "jobs"), true)}
            {jobs.length > 1 &&
              button(t(history ? "collapse" : "history"), () =>
                showHistory(!history),
              )}
          </View>
          {(history ? jobs : jobs.slice(0, 1)).map((j) => {
            const open = expanded.includes(j.jobId),
              done = j.steps.filter((s) => s.status === "verified").length;
            return (
              <View key={j.jobId} style={card}>
                <View style={line}>
                  {label(
                    t(j.status) +
                      " · " +
                      t("verified") +
                      " " +
                      done +
                      "/" +
                      j.steps.length,
                    true,
                  )}
                  {label(new Date(j.createdAt).toLocaleString())}
                  {button(t(open ? "collapse" : "details"), () =>
                    expand(toggle(expanded, j.jobId)),
                  )}
                  {j.status === "running" &&
                    button(t("stopJob"), () =>
                      request({ op: "cancel", jobId: j.jobId }),
                    )}
                </View>
                {open &&
                  j.steps.map((s, i) => (
                    <View key={i} style={{ gap: 4, paddingVertical: 6 }}>
                      {describe(s)}
                      {label(
                        t(s.status === "changed" ? "changedStep" : s.status),
                        true,
                      )}
                    </View>
                  ))}
              </View>
            );
          })}
        </View>
      )}
      {preview ? (
        <>
          {label(t(review ? "reviewPlan" : "results"), true)}
          {label(
            t("summary", {
              total: rows.length,
              missing: ids.length,
              skipped: rows.length - ids.length,
            }),
          )}
          {!ids.length && label(t("noChanges"), true)}
          {selected.length > 500 && label(t("limit"))}
          {review && label(t("warning"), true)}
          {actions}
          <View style={grid}>
            {rows.map((r, i) =>
              review && (!r.actionId || !chosen.has(r.actionId)) ? null : (
                <View key={i} style={tile}>
                  {describe(r)}
                  {!review &&
                    (r.actionId
                      ? button(
                          t(chosen.has(r.actionId) ? "selected" : "missing"),
                          () => select(toggle(selected, r.actionId!)),
                          chosen.has(r.actionId),
                        )
                      : label(t(r.reason)))}
                </View>
              ),
            )}
          </View>
          {!review && rows.length > 4 && actions}
          {notice}
          {review &&
            preview.token &&
            button(
              t("install") + " · " + selected.length,
              () =>
                request({
                  op: "start",
                  token: preview.token!,
                  actionIds: selected,
                  confirm: true,
                }),
              true,
              active || !!failure || pollError,
            )}
        </>
      ) : (
        <>
          <View style={card}>
            <View style={line}>
              {modes.map((m) => (
                <View key={m} style={{ maxWidth: "100%" }}>
                  {button(
                    t(m),
                    () => {
                      if (m !== mode) {
                        session.current?.revoke();
                        setMode(m);
                        setSources([]);
                        setTargets([]);
                        fail(undefined);
                      }
                    },
                    mode === m,
                  )}
                </View>
              ))}
            </View>
            {label(
              t(
                one ? "oneWayHelp" : mode === "pair" ? "pairHelp" : "groupHelp",
              ),
            )}
            {label(t(foreground ? "directTerminal" : "terminal"))}
          </View>
          <View style={line}>
            {label(t("chooseHosts") + " · " + list.length, true)}
            {button(t("refresh"), () => request({ op: "hosts" }))}
            {mode !== "pair" &&
              button(t(one ? "allTargets" : "allMembers"), () => {
                session.current?.revoke();
                const all = list.flatMap((h) =>
                  h.online &&
                  h.serverId &&
                  (!one || !sources.includes(h.serverId))
                    ? [h.serverId]
                    : [],
                );
                if (one) setTargets(all);
                else setSources(all);
              })}
          </View>
          {hosts &&
            list.filter((h) => h.online && h.serverId).length < 2 &&
            label(t(foreground ? "directHosts" : "needHosts"))}
          <View style={grid}>{list.map(machine)}</View>
          {notice}
          {button(
            t(failure || jobs.length ? "retry" : "compare") +
              " · " +
              sources.length +
              (one ? " → " + targets.length : ""),
            scan,
            true,
            !route || active,
          )}
          {hosts && !!extra.length && (
            <View style={card}>
              {label(t("clientOnly"), true)}
              {extra.map((h) => (
                <View key={h.serverId}>
                  {label(
                    wrap(
                      displayName(
                        h.label,
                        displayName(h.serverId, t("unknown")),
                      ),
                    ) +
                      " · " +
                      t(
                        h.status === "online"
                          ? "online"
                          : h.status === "connecting"
                            ? "connecting"
                            : "offline",
                      ),
                  )}
                </View>
              ))}
              {label(t("register"))}
            </View>
          )}
        </>
      )}
    </>
  );
}
