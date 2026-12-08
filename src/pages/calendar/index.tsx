import { useCallback, useEffect, useMemo, useState } from "react";
import { useConfirm } from "../../components/ConfirmDialog";
import {
  expiryAdd,
  expiryDelete,
  expiryUpdate,
  getExpiries,
  getQuotaOverview,
  type Expiry,
  type ExpiryKind,
  type QuotaOverview,
} from "../../ipc/quota";

const KIND_LABELS: Record<ExpiryKind, string> = {
  credit_batch: "积分批次",
  membership: "会员",
  trial: "试用",
  renewal: "续费",
};

const KIND_COLORS: Record<ExpiryKind, string> = {
  credit_batch: "#2f5bff",
  membership: "#16a34a",
  trial: "#d99f00",
  renewal: "#d92d3f",
};

const OFFSET_OPTIONS = [7, 3, 1, 0];
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

interface ExpiryFormState {
  id: number | null;
  kind: ExpiryKind;
  title: string;
  amount: string;
  unit: string;
  expiresOn: string;
  offsets: number[];
  accountId: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

function todayString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function daysLeft(expiresOn: string): number {
  const target = new Date(`${expiresOn}T00:00:00`);
  const today = new Date(`${todayString()}T00:00:00`);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

export default function CalendarPage() {
  const [expiries, setExpiries] = useState<Expiry[]>([]);
  const [overview, setOverview] = useState<QuotaOverview | null>(null);
  const [cursor, setCursor] = useState(() => new Date());
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [form, setForm] = useState<ExpiryFormState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();

  const load = useCallback(async () => {
    try {
      const [items, data] = await Promise.all([getExpiries(), getQuotaOverview()]);
      setExpiries(items);
      setOverview(data);
    } catch (error) {
      setNotice(String(error));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all([getExpiries(), getQuotaOverview()])
      .then(([items, data]) => {
        if (!alive) return;
        setExpiries(items);
        setOverview(data);
      })
      .catch((error) => {
        if (alive) setNotice(String(error));
      });
    return () => {
      alive = false;
    };
  }, []);

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const monthKey = `${year}-${pad(month + 1)}`;
  const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthItems = useMemo(
    () => expiries.filter((item) => item.expiresOn.startsWith(monthKey)),
    [expiries, monthKey],
  );
  const byDay = useMemo(() => {
    const map = new Map<string, Expiry[]>();
    for (const item of monthItems) {
      const list = map.get(item.expiresOn) ?? [];
      list.push(item);
      map.set(item.expiresOn, list);
    }
    return map;
  }, [monthItems]);

  const flatAccounts = useMemo(
    () =>
      (overview?.platforms ?? []).flatMap((platform) =>
        platform.accounts.map((account) => ({
          id: account.id,
          name: `${platform.name} · ${account.label}`,
        })),
      ),
    [overview],
  );

  const openCreate = () => {
    setForm({
      id: null,
      kind: "membership",
      title: "",
      amount: "",
      unit: "",
      expiresOn: selectedDay ?? todayString(),
      offsets: [7, 3, 1, 0],
      accountId: "",
    });
  };

  const openEdit = (item: Expiry) => {
    setForm({
      id: item.id,
      kind: item.kind,
      title: item.title,
      amount: item.amount != null ? String(item.amount) : "",
      unit: item.unit,
      expiresOn: item.expiresOn,
      offsets: item.remindOffsets,
      accountId: item.accountId != null ? String(item.accountId) : "",
    });
  };

  const save = async (state: ExpiryFormState) => {
    const parsedAmount = state.amount.trim() === "" ? null : Number(state.amount);
    const amount =
      parsedAmount != null && Number.isFinite(parsedAmount) ? parsedAmount : null;
    try {
      if (state.id == null) {
        await expiryAdd({
          kind: state.kind,
          title: state.title,
          amount,
          unit: state.unit,
          expiresOn: state.expiresOn,
          remindOffsets: state.offsets,
          accountId: state.accountId ? Number(state.accountId) : null,
        });
      } else {
        await expiryUpdate({
          id: state.id,
          kind: state.kind,
          title: state.title,
          amount,
          unit: state.unit,
          expiresOn: state.expiresOn,
          remindOffsets: state.offsets,
        });
      }
      setForm(null);
      await load();
      setNotice("到期事项已保存");
    } catch (error) {
      setNotice(String(error));
    }
  };

  const remove = async (item: Expiry) => {
    if (
      !(await confirm({
        title: "删除到期事项",
        message: `删除到期事项「${item.title}」？`,
        confirmLabel: "删除",
        danger: true,
      }))
    )
      return;
    try {
      await expiryDelete(item.id);
      await load();
    } catch (error) {
      setNotice(String(error));
    }
  };

  const listItems = selectedDay
    ? monthItems.filter((item) => item.expiresOn === selectedDay)
    : monthItems;

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>到期日历</h1>
          <p>积分批次 / 会员 / 试用 / 续费四类事项，按偏移天数提醒</p>
        </div>
        <div className="home-actions">
          <button
            className="btn ghost"
            onClick={() => {
              setCursor(new Date(year, month - 1, 1));
              setSelectedDay(null);
            }}
          >
            上月
          </button>
          <span className="calendar-month">
            {year} 年 {month + 1} 月
          </span>
          <button
            className="btn ghost"
            onClick={() => {
              setCursor(new Date(year, month + 1, 1));
              setSelectedDay(null);
            }}
          >
            下月
          </button>
          <button className="btn primary" onClick={openCreate}>
            添加事项
          </button>
        </div>
      </header>

      {notice && <div className="banner info">{notice}</div>}

      <div className="calendar-layout">
        <div className="calendar-grid">
          {WEEKDAYS.map((day) => (
            <div className="calendar-weekday" key={day}>
              {day}
            </div>
          ))}
          {Array.from({ length: firstWeekday }).map((_, index) => (
            <div className="calendar-cell empty" key={`pad-${index}`} />
          ))}
          {Array.from({ length: daysInMonth }).map((_, index) => {
            const day = index + 1;
            const dateKey = `${monthKey}-${pad(day)}`;
            const items = byDay.get(dateKey) ?? [];
            return (
              <button
                className={`calendar-cell day ${selectedDay === dateKey ? "selected" : ""} ${
                  dateKey === todayString() ? "today" : ""
                }`}
                key={dateKey}
                onClick={() => setSelectedDay(selectedDay === dateKey ? null : dateKey)}
              >
                <span className="calendar-day-num">{day}</span>
                <span className="calendar-dots">
                  {items.slice(0, 4).map((item) => (
                    <span
                      className="calendar-dot"
                      style={{ background: KIND_COLORS[item.kind] }}
                      key={item.id}
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>

        <aside className="calendar-side">
          <div className="calendar-side-head">
            <span>{selectedDay ?? `${month + 1} 月`} 到期事项</span>
            {selectedDay && (
              <button className="link-btn" onClick={() => setSelectedDay(null)}>
                显示整月
              </button>
            )}
          </div>
          {listItems.length === 0 && (
            <p className="hint">本月暂无到期事项，点「添加事项」录入。</p>
          )}
          <ul className="expiry-list">
            {listItems.map((item) => {
              const left = daysLeft(item.expiresOn);
              return (
                <li className="expiry-card" key={item.id}>
                  <div className="expiry-head">
                    <span
                      className="tag"
                      style={{ borderColor: `${KIND_COLORS[item.kind]}55` }}
                    >
                      {KIND_LABELS[item.kind]}
                    </span>
                    <span className="mini-tag">
                      {left < 0 ? "已过期" : left === 0 ? "今天到期" : `${left} 天后`}
                    </span>
                  </div>
                  <div className="expiry-title">{item.title}</div>
                  <div className="news-meta">
                    <span>{item.expiresOn}</span>
                    {item.amount != null && (
                      <span>
                        {item.amount} {item.unit}
                      </span>
                    )}
                    <span>提醒：{item.remindOffsets.map((offset) => `提前 ${offset} 天`).join(" / ")}</span>
                  </div>
                  <div className="card-actions">
                    <button className="btn ghost small" onClick={() => openEdit(item)}>
                      编辑
                    </button>
                    <button className="btn danger small" onClick={() => void remove(item)}>
                      删除
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>
      </div>

      {form && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal narrow">
            <header className="modal-head">
              <h2>{form.id == null ? "添加到期事项" : "编辑到期事项"}</h2>
              <button className="icon-btn" onClick={() => setForm(null)}>
                关闭
              </button>
            </header>
            <div className="modal-body">
              <label className="field">
                <span>类型</span>
                <select
                  value={form.kind}
                  onChange={(event) =>
                    setForm({ ...form, kind: event.target.value as ExpiryKind })
                  }
                >
                  {(Object.keys(KIND_LABELS) as ExpiryKind[]).map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>标题</span>
                <input
                  value={form.title}
                  onChange={(event) => setForm({ ...form, title: event.target.value })}
                  placeholder="例如：腾讯元宝会员到期"
                />
              </label>
              <label className="field">
                <span>到期日期</span>
                <input
                  type="date"
                  value={form.expiresOn}
                  onChange={(event) =>
                    setForm({ ...form, expiresOn: event.target.value })
                  }
                />
              </label>
              <div className="field-row">
                <label className="field">
                  <span>数量（可选）</span>
                  <input
                    type="number"
                    value={form.amount}
                    onChange={(event) =>
                      setForm({ ...form, amount: event.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>单位</span>
                  <input
                    value={form.unit}
                    onChange={(event) => setForm({ ...form, unit: event.target.value })}
                    placeholder="积分 / 天"
                  />
                </label>
              </div>
              <label className="field">
                <span>关联账号（可选）</span>
                <select
                  value={form.accountId}
                  onChange={(event) =>
                    setForm({ ...form, accountId: event.target.value })
                  }
                  disabled={form.id != null}
                >
                  <option value="">不关联</option>
                  {flatAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="field">
                <span>提醒偏移</span>
                <div className="offset-row">
                  {OFFSET_OPTIONS.map((offset) => (
                    <label className="checkbox" key={offset}>
                      <input
                        type="checkbox"
                        checked={form.offsets.includes(offset)}
                        onChange={(event) => {
                          const next = event.target.checked
                            ? [...form.offsets, offset]
                            : form.offsets.filter((value) => value !== offset);
                          setForm({ ...form, offsets: next.sort((a, b) => b - a) });
                        }}
                      />
                      提前 {offset} 天
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <footer className="modal-foot">
              <button className="btn ghost" onClick={() => setForm(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!form.title.trim() || !form.expiresOn}
                onClick={() => void save(form)}
              >
                保存
              </button>
            </footer>
          </div>
        </div>
      )}

      {confirmDialog}
    </section>
  );
}
