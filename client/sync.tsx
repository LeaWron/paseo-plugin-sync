import { messages } from "./messages";
import { rpcKeys } from "./resources";
import {
  useTranslation,
  useRpc,
  type PluginScreenProps,
} from "@getpaseo/plugin/client";
import { useState } from "react";
import { View, ScrollView, Pressable, Text, TextInput } from "react-native";
import { sync, type Result } from "../shared/sync";
export function SyncScreen({ theme, layout }: PluginScreenProps) {
  const { t } = useTranslation(messages);
  function display(value: string) {
    const key = rpcKeys.get(value);
    return key ? t(key) : value;
  }
  const c = theme.colors,
    call = useRpc(sync);
  const [text, edit] = useState(""),
    [data, set] = useState<Result>({ target: "" }),
    [selected, select] = useState<string[]>([]),
    [confirm, ask] = useState(false),
    [busy, wait] = useState<"" | "loading" | "connecting" | { id: string }>(""),
    [log, report] = useState<{ id: string; status: string }[]>([]);
  const [remote, mode] = useState(true),
    [hosts, setHosts] = useState<Result["choices"]>(),
    [spaces, setSpaces] = useState<Result["choices"]>(),
    [serverId, host] = useState(""),
    [workspaceId, space] = useState("");
  const destination = remote ? { serverId, workspaceId } : undefined;
  function reset() {
    set({ target: "" });
    change([]);
    report([]);
  }
  async function discover(id?: string) {
    reset();
    host(id ?? "");
    space("");
    setSpaces(undefined);
    if (!id) setHosts(undefined);
    wait("connecting");
    try {
      const r = await call(
        id ? { op: "spaces", serverId: id } : { op: "hosts" },
      );
      set(r);
      if (id) setSpaces(r.choices);
      else setHosts(r.choices);
    } catch {
      set({ target: "未知", error: "连接失败，请刷新主机" });
    } finally {
      wait("");
    }
  }
  const rows = data.rows ?? [],
    missing = rows.filter((x) => x.reason === "缺失").map((x) => x.id);
  const ink = { color: c.foreground },
    line = {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 10,
    } as const;
  function button(label: string, fn: () => void, primary = false) {
    return (
      <Pressable
        accessibilityRole="button"
        disabled={!!busy}
        onPress={fn}
        style={{
          paddingHorizontal: 15,
          paddingVertical: 8,
          borderRadius: 9,
          opacity: busy ? 0.55 : 1,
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
  async function run(op: "export" | "preview" | "install", retry?: string) {
    if (busy) return;
    wait("loading");
    ask(false);
    report([]);
    const messages: typeof log = [];
    try {
      if (!remote && op === "preview" && text.length > 250000) {
        set({ target: data.target, error: "清单超过 250000 字符" });
        return;
      }
      if (op === "install" && confirm && data.token) {
        for (const id of selected) {
          wait({ id });
          try {
            const r = await call({
              op: "install",
              id,
              destination,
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
      const r = await call(
        remote
          ? { op: "scan", destination: { serverId, workspaceId } }
          : op === "export"
            ? { op }
            : { op: "preview", text },
      );
      set(r);
      if (r.text) edit(r.text);
      change(
        r.rows
          ?.filter(
            (x) =>
              x.reason === "缺失" &&
              (retry ? retry === x.id : op === "preview"),
          )
          .map((x) => x.id) ?? [],
      );
    } catch {
      set({ target: "未知", error: "读取失败，请检查连接或清单长度后重试" });
    } finally {
      wait("");
    }
  }
  const target =
    data.target === "未知" ? t("unknown") : data.target || t("pending");
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 14 : 20,
        gap: 10,
        maxWidth: 900,
        width: "100%",
        alignSelf: "center",
      }}
    >
      <Text style={{ ...ink, fontSize: 26, fontWeight: "700" }}>
        {t("title")}
      </Text>
      <View style={line}>
        {button(
          t("remote"),
          () => {
            reset();
            mode(true);
          },
          remote,
        )}
        {button(
          t("local"),
          () => {
            reset();
            mode(false);
          },
          !remote,
        )}
      </View>
      {remote ? (
        <>
          <Text selectable style={ink}>
            {t("remoteHelp")}
          </Text>
          {button(t("refresh"), () => discover())}
          {hosts?.length === 0 && <Text style={ink}>{t("empty")}</Text>}
          {hosts?.map((h) => (
            <View key={h.key}>
              {button(
                h.label + " · " + h.key,
                () => discover(h.key),
                serverId === h.key,
              )}
            </View>
          ))}
          {spaces && (
            <Text style={ink}>{spaces.length ? t("choose") : t("none")}</Text>
          )}
          {spaces?.map((w) => (
            <View key={w.key}>
              {button(
                w.label + " · " + w.key,
                () => {
                  reset();
                  space(w.key);
                },
                workspaceId === w.key,
              )}
            </View>
          ))}
          {!!workspaceId && button(t("scan"), () => run("preview"), true)}
          <Text selectable style={ink}>
            {target}
          </Text>
        </>
      ) : (
        <>
          <Text selectable style={ink}>
            {data.rows && !confirm ? t("localTarget") : `${t("target")} ${target}`}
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
              height: data.rows ? 48 : 112,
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
        </>
      )}
      {!!busy && (
        <Text style={ink}>
          {typeof busy === "string"
            ? t(busy)
            : t("installing") + " · " + busy.id}
        </Text>
      )}
      {log.map(({ id, status }) => (
        <Text selectable key={id} style={ink}>
          {id} · {display(status)}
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
                  .map((source) => "\n• " + source)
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
              <View style={{ flex: 1, minWidth: 145, gap: 5 }}>
                <Text selectable style={{ ...ink, fontWeight: "600" }}>
                  {x.id}　{x.version}
                </Text>
                <Text selectable style={{ ...ink, opacity: 0.7 }}>
                  {x.source ?? "—"}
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
                    button(t("retry"), () => run("preview", x.id))}
                </>
              ) : (
                <Text style={ink}>{display(x.reason)}</Text>
              )}
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}
