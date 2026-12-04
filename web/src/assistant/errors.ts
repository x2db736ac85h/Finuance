// What to do about an assistant error (PLAN task 13.7: error states with concrete fixes). Codes are
// the server's error kinds (llm), its problem codes, and the panel's own. The advice is the web
// app's own and is translated; the server's message stays as it was written (task 30.16).

import { msg, tm, type Msg } from '../i18n/core';

const FIXES: Record<string, Msg> = {
  unreachable: msg(
    'Start the model server (LM Studio: Developer tab → Start server; Ollama: ollama serve), or ask your admin to check the connection.',
  ),
  auth: msg('The model server rejected the API key. Ask your admin to check the connection’s key.'),
  tools_rejected: msg('This model can’t look up data with tools. Choose Plan mode in the assistant settings.'),
  context_too_long: msg('The conversation no longer fits this model. Start a new chat, or lower the rows per lookup.'),
  model_not_found: msg('The model isn’t available. Load it in LM Studio (or ollama pull it), or pick another model.'),
  timeout: msg('The model took too long. Try a smaller model, or turn thinking off.'),
  rate_limited: msg('Too many requests. Wait a moment and ask again.'),
  run_in_progress: msg('Another answer is still being written (maybe in another tab). Wait for it or stop it.'),
  assistant_busy: msg('The assistant is busy with other questions. Try again in a moment.'),
  assistant_unavailable: msg('Check the connection in the assistant settings.'),
  consent_required: msg('Agree to send data to this cloud connection, or choose a local one.'),
  interrupted: msg('The connection dropped. Ask again.'),
};

/**
 * An error's message with the advice for its code, as sentences. The server's own words can be a
 * fragment ("this cloud connection needs your agreement first"): it gets its capital and its full
 * stop, so the two don't run together (issue 97).
 */
export function errorText(message: string, code: string): string {
  const fix = fixFor(code);
  const m = message.trim();
  if (!m) return fix ?? '';
  const sentence = m.charAt(0).toUpperCase() + m.slice(1) + (/[.!?…:]$/.test(m) ? '' : '.');
  return fix && fix !== m && fix !== sentence ? `${sentence} ${fix}` : sentence;
}

/** The advice for an error code, or undefined when the message says it all. */
export function fixFor(code: string): string | undefined {
  const fix = FIXES[code];
  return fix && tm(fix);
}
