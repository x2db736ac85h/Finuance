// One message of the chat (legacy renderChat and stepHtml): a question, or an answer with its
// reasoning, its lookups (exactly what went back to the model, with Show in table) and its meta line.

import { useState } from 'react';

import { msg, t, tm, tn, tx, type Msg } from '../i18n/core';
import { fmtOneDecimal } from '../lib/format';
import { ErrorInfo } from '../ui/ErrorInfo';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { attachmentUrl, type Step } from '../api/hooks/assistant';
import { AdviceWindow, adviceRefs, type AdviceRef } from './Advice';
import type { AiTurn, UiTurn } from './chatStore';
import { errorText } from './errors';
import { Markdown } from './md';
import { ProposalCard } from './Proposal';
import { ProposalBar } from './ProposalBar';

/** What each of the server's tools did, by its name; a tool this app doesn't know shows its name. */
const NICE: Record<string, Msg> = {
  search_transactions: msg('Searched transactions'),
  aggregate_transactions: msg('Summarised transactions'),
  find_values: msg('Looked up names'),
  month_overview: msg('Read the month overview'),
  recurring_payments: msg('Looked for recurring payments'),
  budget_status: msg('Checked the budgets'),
  group_summary: msg('Summarised the group'),
  goal_status: msg('Checked the goals'),
  find_receipt_match: msg('Looked for the receipt’s payment'),
  search_advice: msg('Searched the advice library'),
  propose_action: msg('Proposed a change'),
};

function toolName(tool: string): string {
  const nice = NICE[tool];
  return nice ? tm(nice) : tool;
}

/**
 * The mark the server (and the panel, when it closes the connection) puts at the end of an answer
 * that was stopped (assistant/history.go). It is shown in the interface's words.
 */
const STOPPED = '_Stopped._';

/** An answer's text without the stopped mark, and whether it had one. */
function stoppedOf(content: string): { text: string; stopped: boolean } {
  if (!content.endsWith(STOPPED)) return { text: content, stopped: false };
  return { text: content.slice(0, -STOPPED.length).trimEnd(), stopped: true };
}

function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 1);
  } catch {
    return json;
  }
}

export function StepView({ step, onShow }: { step: Step; onShow?: (s: Step) => void }) {
  const [reading, setReading] = useState<AdviceRef | null>(null);
  const articles = step.tool === 'search_advice' ? adviceRefs(step.result) : [];
  return (
    <>
      {articles.length > 0 && (
        <div className="advice-refs">
          {articles.map((a) => (
            <button
              key={`${a.language}/${a.slug}`}
              type="button"
              className="link"
              onClick={() => {
                setReading(a);
              }}
            >
              <Icon name="info" /> {a.title}
            </button>
          ))}
        </div>
      )}
      {reading && (
        <AdviceWindow
          article={reading}
          onClose={() => {
            setReading(null);
          }}
        />
      )}
      <details className="step">
        <summary>
          <Icon name="search" />
          <span className="st-t">
            <b>{toolName(step.tool)}</b> · {step.summary}
          </span>
          {step.toolFilter && onShow && (
            <button
              type="button"
              className="link"
              title={t('Show the matching rows in the table')}
              onClick={(e) => {
                e.preventDefault();
                onShow(step);
              }}
            >
              {t('Show in table')}
            </button>
          )}
        </summary>
        <div className="step-b">
          <div className="lbl">{t('Sent to the model')}</div>
          <pre>{pretty(step.result) + (step.truncated ? '\n…' : '')}</pre>
        </div>
      </details>
    </>
  );
}

/** The legacy meta line: "2.4 s · ~1,830 tokens sent · 1 lookup · plan mode". */
export function metaLine(turn: AiTurn): string {
  const m = turn.meta;
  if (!m) return '';
  const parts = [
    t('{seconds} s', { seconds: fmtOneDecimal(m.durationMs / 1000) }),
    tn(m.approxTokensSent, '~{n} token sent', '~{n} tokens sent'),
    tn(m.lookups, '{n} lookup', '{n} lookups'),
  ];
  if (m.mode === 'plan') parts.push(t('plan mode'));
  if (m.stopped) parts.push(tx('an answer the person stopped', 'stopped'));
  parts.push(m.model);
  return parts.join(' · ');
}

export function TurnView({
  turn,
  last,
  chatId,
  onShow,
  onEdit,
  editing,
  onRetry,
}: {
  turn: UiTurn;
  last: boolean;
  /** The chat the turn belongs to (proposals are applied with it). */
  chatId: string | null;
  onShow: (s: Step, t: AiTurn) => void;
  /** A question: put it back into the field to be changed and sent again (Phase 27). */
  onEdit?: () => void;
  /** This question is the one being changed. */
  editing?: boolean;
  /** A failed answer: ask its question again. */
  onRetry?: () => void;
}) {
  if (turn.role === 'user') {
    return (
      <div className={editing ? 'msg user editing' : 'msg user'}>
        {chatId && turn.attachments && turn.attachments.length > 0 && (
          <div className="photos">
            {turn.attachments.map((a) => (
              <img
                key={a.id}
                src={attachmentUrl(chatId, a.id)}
                width={a.width}
                height={a.height}
                alt={t('Attached photo')}
              />
            ))}
          </div>
        )}
        <div className="bub">{turn.content}</div>
        {onEdit && (
          <IconButton
            icon="pen"
            size="sm"
            title={t('Edit this question (↑ in the empty field edits the last one)')}
            onClick={onEdit}
          />
        )}
      </div>
    );
  }
  const thinking = turn.reasoning.trim();
  const answer = stoppedOf(turn.content);
  return (
    <div className="msg ai">
      {thinking && (
        <details className="think">
          <summary>{turn.pending && last && !turn.content ? t('Thinking…') : t('Thinking')}</summary>
          <div>{thinking}</div>
        </details>
      )}
      {turn.steps.map((s, i) => (
        <StepView
          key={i}
          step={s}
          onShow={(st) => {
            onShow(st, turn);
          }}
        />
      ))}
      {/* several proposals: one bar for all of them, above their cards (Phase 28); a line to remember is not one of them */}
      {!turn.pending && (
        <ProposalBar
          chatId={chatId}
          proposals={turn.steps.flatMap((s) => (s.proposal && s.proposal.action !== 'remember' ? [s.proposal] : []))}
        />
      )}
      {turn.steps.map(
        (s, i) =>
          s.proposal && (
            <ProposalCard
              key={`p${String(i)}`}
              proposal={s.proposal}
              chatId={chatId}
              onShow={() => {
                const tf = s.proposal?.toolFilter;
                if (tf) onShow({ ...s, toolFilter: tf }, turn);
              }}
            />
          ),
      )}
      <div className="bub md">
        {answer.text ? (
          <Markdown text={answer.text} />
        ) : turn.pending ? (
          <span className="typing" aria-label={t('Writing')}>
            <i />
            <i />
            <i />
          </span>
        ) : null}
        {/* as the markdown drew the mark: a paragraph in italics */}
        {answer.stopped && (
          <p>
            <i>{t('Stopped.')}</i>
          </p>
        )}
      </div>
      {turn.error && (
        <div className="conn-err" role="alert">
          <span>{errorText(turn.error.message, turn.error.code)}</span>
          {turn.error.details && <ErrorInfo details={turn.error.details} />}
          {onRetry && <IconButton icon="retry" title={t('Ask again')} onClick={onRetry} />}
        </div>
      )}
      {turn.meta && <div className="meta">{metaLine(turn)}</div>}
    </div>
  );
}
