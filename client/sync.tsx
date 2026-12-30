import { wrap } from "./plan";
import { messages } from "./messages";
import { rpcKeys } from "./resources";
import {
  getPaseoClient,
  useTranslation,
  useRpc,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { useLayoutEffect, useRef, useState } from "react";
import { View, ScrollView, Pressable, Text, TextInput } from "react-native";
import { sync, type Result } from "../shared/sync";
import { Fleet } from "./fleet";
export function SyncScreen(props: PluginScreenProps) {
  return <AccountScreen key={props.host.id} {...props} />;
}
function AccountScreen(props: PluginScreenProps) {
  const { t } = useTranslation(messages);
  const [account, setAccount] = useState<string>();
  const id = props.host.id;
  useLayoutEffect(() => {
    let alive = true,
      timer: ReturnType<typeof setTimeout>,
      timeout: ReturnType<typeof setTimeout>;
    async function check() {
      let next = "";
      try {
        const status = await Promise.race([
          getPaseoClient(id).access.status(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(Error()), 8000);
          }),
        ]);
        next = status.currentAccount.id;
      } catch {
      } finally {
        clearTimeout(timeout);
      }
      if (alive) {
        setAccount(next);
        timer = setTimeout(check, 3000);
      }
    }
    void check();
    return () => {
      alive = false;
      clearTimeout(timer);
      clearTimeout(timeout);
    };
  }, [id]);
  return account ? (
    <Screen key={account} {...props} account={account} />
  ) : (
    <Text style={{ color: props.theme.colors.foreground, padding: 16 }}>
      {t(account === undefined ? "connecting" : "connection")}
    </Text>
  );
}
type Channel = "remote" | "foreground" | "local";
function Screen({
  theme,
  layout,
  host,
  account,
}: PluginScreenProps & { account: string }) {
  const [channel, mode] = useState<Channel>("remote");
  const remote = channel !== "local";
  const current = useRef(channel);
  const locked = useRef(false);
  const [blocked, block] = useState(false);
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function verify() {
    const status = await getPaseoClient(host.id).access.status();
    if (
      !alive.current ||
      current.current !== channel ||
      status.currentAccount.id !== account
    )
      throw Error();
  }
  function switchTo(next: Channel) {
    if (
      current.current !== channel ||
      next === channel ||
      locked.current ||
      blocked
    )
      return;
    current.current = next;
    set({ target: "" });
    change([]);
    report([]);
    mode(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }
  const scroll = useRef<ScrollView>(null);
  const { t } = useTranslation(messages);
  function display(value: string) {
    const key = rpcKeys.get(value);
    return key ? t(key) : t("failed");
  }
  const c = theme.colors,
    call = useRpc(sync);
  const [text, edit] = useState(""),
    [data, set] = useState<Result>({ target: "" }),
    [selected, select] = useState<string[]>([]),
    [confirm, ask] = useState(false),
    [busy, wait] = useState<"" | "loading" | "connecting" | { id: string }>(""),
    [log, report] = useState<{ id: string; status: string }[]>([]);
  const rows = data.rows ?? [],
    missing = rows.filter((x) => x.reason === "缺失").map((x) => x.id);
  const ink = { color: c.foreground },
    line = {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 10,
    } as const;
  function button(
    label: string,
    fn: () => void,
    primary = false,
    disabled = false,
  ) {
    return (
      <Pressable
        accessibilityRole="button"
        disabled={!!busy || disabled}
        onPress={fn}
        style={{
          paddingHorizontal: 15,
          minHeight: 44,
          maxWidth: "100%",
          justifyContent: "center",
          paddingVertical: 8,
          borderRadius: 9,
          opacity: busy || disabled ? 0.55 : 1,
          backgroundColor: primary ? c.accent : c.surface1,
        }}
      >
        <Text
          style={{
            fontWeight: "600",
            color: primary ? c.accentForeground : c.foreground,
          }}
        >
          {label}
        </Text>
      </Pressable>
    );
  }
  function change(ids: string[]) {
    ask(false);
    select(ids);
  }
  async function run(op: "export" | "preview" | "install") {
    if (busy || locked.current || current.current !== "local" || !alive.current)
      return;
    locked.current = true;
    wait("loading");
    ask(false);
    report([]);
    const messages: typeof log = [];
    try {
      if (op === "preview" && text.length > 250000) {
        set({ target: data.target, error: "清单超过 250000 字符" });
        return;
      }
      if (op === "install" && confirm && data.token) {
        for (const id of selected) {
          wait({ id });
          try {
            await verify();
            const r = await call({
              op: "install",
              id,
              token: data.token,
              confirm: true,
            });
            messages.push({ id, status: r.error ?? "已验证运行" });
            if (r.error) {
              report([...messages]);
              break;
            }
          } catch {
            messages.push({ id, status: "请求中断，请刷新核实" });
            report([...messages]);
            set({ target: data.target });
            change([]);
            return;
          }
          report([...messages]);
        }
      }
      await verify();
      const r = await call(op === "export" ? { op } : { op: "preview", text });
      set(r);
      if (r.text) edit(r.text);
      change([]);
    } catch {
      set({ target: "未知", error: "读取失败，请检查连接或清单长度后重试" });
    } finally {
      locked.current = false;
      wait("");
    }
  }
  const target =
    data.target === "未知" ? t("unknown") : wrap(data.target || t("pending"));
  return (
    <ScrollView
      ref={scroll}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 14 : 20,
        gap: 10,
        maxWidth: remote ? 1180 : 900,
        width: "100%",
        alignSelf: "center",
      }}
    >
      <Text style={{ ...ink, fontSize: 26, fontWeight: "700" }}>
        {t("title")}
      </Text>
      <Text style={ink}>{t("channel")}</Text>
      <View style={line}>
        {(["remote", "foreground", "local"] as const).map((next) => (
          <View key={next} style={{ maxWidth: "100%" }}>
            {button(
              (next === channel ? "✓ " : "") + t(next),
              () => switchTo(next),
              channel === next,
              blocked,
            )}
          </View>
        ))}
      </View>
      {remote ? (
        <Fleet
          key={channel}
          foreground={channel === "foreground"}
          locked={locked}
          block={block}
          verify={verify}
          valid={() => alive.current && current.current === channel}
          top={() => scroll.current?.scrollTo({ y: 0, animated: false })}
          theme={theme}
          layout={layout}
          host={host}
        />
      ) : (
        <>
          <Text selectable style={ink}>
            {data.rows && !confirm
              ? t("localTarget")
              : `${t("target")} ${target}`}
          </Text>
          {!data.rows && (
            <Text style={{ ...ink, opacity: 0.75 }}>{t("help")}</Text>
          )}
          <TextInput
            placeholderTextColor={c.foreground}
            accessibilityLabel={t("list")}
            multiline
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            selectTextOnFocus={!!data.text}
            placeholder={t("paste")}
            value={text}
            onChangeText={(v) => {
              edit(v);
              set({ target: data.target });
              change([]);
              report([]);
            }}
            style={{
              ...ink,
              minHeight: data.rows ? 72 : 112,
              maxHeight: 260,
              textAlignVertical: "top",
              backgroundColor: c.surface1,
              padding: 14,
              borderRadius: 12,
              fontSize: 13,
            }}
          />
          <View style={line}>
            {button(t("exportList"), () => run("export"))}
            {!!text &&
              button(
                data.rows ? t("again") : t("compare"),
                () => run("preview"),
                true,
              )}
          </View>
          {!!busy && (
            <Text style={ink}>
              {typeof busy === "string"
                ? t(busy)
                : t("installing") + " · " + wrap(busy.id)}
            </Text>
          )}
          {log.map(({ id, status }) => (
            <Text selectable key={id} style={ink}>
              {wrap(id)} · {display(status)}
            </Text>
          ))}
          {!!data.error && (
            <Text selectable style={ink}>
              {display(data.error)}
            </Text>
          )}
          {data.rows && (
            <>
              <Text style={{ ...ink, fontSize: 17, fontWeight: "600" }}>
                {t("summary", {
                  total: rows.length,
                  missing: missing.length,
                  skipped: rows.length - missing.length,
                })}
              </Text>
              {!!missing.length && (
                <View style={line}>
                  {button(t("all"), () => change(missing))}
                  {button(t("clear"), () => change([]))}
                  {!!selected.length &&
                    !confirm &&
                    button(
                      t("review") + " · " + selected.length,
                      () => ask(true),
                      true,
                    )}
                </View>
              )}
              {confirm && (
                <>
                  <Text selectable style={ink}>
                    {target}
                    {"\n"}
                    {t("warning")}
                    {rows
                      .filter((x) => selected.includes(x.id))
                      .map((x) => x.source)
                      .map((source) => "\n• " + wrap(source ?? "—"))
                      .join("")}
                  </Text>
                  <View style={line}>
                    {button(t("cancel"), () => ask(false))}
                    {button(t("install"), () => run("install"), true)}
                  </View>
                </>
              )}
              {rows.map((x) => (
                <View
                  key={x.id}
                  style={{
                    ...line,
                    paddingVertical: 8,
                    borderTopWidth: 1,
                    borderColor: c.surface1,
                  }}
                >
                  <View
                    style={{
                      flex: 1,
                      maxWidth: "100%",
                      minWidth: 0,
                      flexBasis: 145,
                      gap: 5,
                    }}
                  >
                    <Text selectable style={{ ...ink, fontWeight: "600" }}>
                      {wrap(x.id)}　{wrap(x.version ?? "")}
                    </Text>
                    <Text selectable style={{ ...ink, opacity: 0.7 }}>
                      {wrap(x.source ?? "—")}
                    </Text>
                  </View>
                  {x.reason === "缺失" ? (
                    <>
                      {button(
                        selected.includes(x.id) ? t("selected") : t("missing"),
                        () =>
                          change(
                            selected.includes(x.id)
                              ? selected.filter((i) => i !== x.id)
                              : [...selected, x.id],
                          ),
                        selected.includes(x.id),
                      )}
                      {log.some((m) => m.id === x.id) &&
                        button(t("retry"), () => run("preview"))}
                    </>
                  ) : (
                    <Text style={{ ...ink, maxWidth: "100%" }}>
                      {display(x.reason)}
                    </Text>
                  )}
                </View>
              ))}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}
