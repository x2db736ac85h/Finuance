import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { ApiError, type Schemas } from '../api/client';
import { keys } from '../api/keys';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { useLayers } from './layers';
import { Menu, MenuItem } from './Menu';
import { Modal } from './Modal';
import { Popover, usePopover } from './Popover';
import { Toaster } from './Toast';
import { errorToast, toast, useToasts } from './toastStore';

describe('Button', () => {
  it('wraps a label of words so that it can shorten, and leaves other content alone (Phase 28)', () => {
    render(
      <>
        <Button>Create account</Button>
        <Button>Undo all ({3})</Button>
        <Button>
          <b>Bold</b>
        </Button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Create account' }).querySelector('.btn-t')?.textContent).toBe(
      'Create account',
    );
    expect(screen.getByRole('button', { name: 'Undo all (3)' }).querySelector('.btn-t')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Bold' }).querySelector('.btn-t')).toBeNull();
  });
});

function PopoverDemo() {
  const p = usePopover();
  return (
    <>
      <Button onClick={p.toggle}>Open</Button>
      <span>outside</span>
      <Popover open={p.open} anchor={p.anchor} onClose={p.close} label="Demo">
        <input aria-label="inside" />
      </Popover>
    </>
  );
}

function MenuDemo({ onPick }: { onPick: (s: string) => void }) {
  const p = usePopover();
  return (
    <>
      <Button onClick={p.toggle}>Menu</Button>
      <Menu open={p.open} anchor={p.anchor} onClose={p.close} label="Actions">
        {['One', 'Two', 'Three'].map((x) => (
          <MenuItem
            key={x}
            onSelect={() => {
              onPick(x);
              p.close();
            }}
          >
            {x}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

function ModalDemo() {
  const [open, setOpen] = useState(true);
  return (
    <Modal
      open={open}
      onClose={() => {
        setOpen(false);
      }}
      title="Window"
    >
      <p>body</p>
    </Modal>
  );
}

describe('Popover', () => {
  it('opens at its button, registers a layer and closes on Esc and outside click', async () => {
    const user = userEvent.setup();
    render(<PopoverDemo />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('dialog', { name: 'Demo' }).className).toBe('pop');
    expect(useLayers.getState().pop).toBe(1);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(useLayers.getState().pop).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByText('outside'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('toggles from its own button', async () => {
    const user = userEvent.setup();
    render(<PopoverDemo />);
    const btn = screen.getByRole('button', { name: 'Open' });
    await user.click(btn);
    await user.click(btn);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

describe('Menu', () => {
  it('is operable with the arrow keys and Enter', async () => {
    const pick = vi.fn();
    const user = userEvent.setup();
    render(<MenuDemo onPick={pick} />);
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe('One');
    });
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(document.activeElement?.textContent).toBe('One');
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement?.textContent).toBe('Three');
    await user.keyboard('{Enter}');
    expect(pick).toHaveBeenCalledWith('Three');
  });
});

describe('Modal', () => {
  it('closes with Esc', async () => {
    const user = userEvent.setup();
    render(<ModalDemo />);
    expect(screen.getByRole('dialog', { name: 'Window' })).toBeTruthy();
    expect(useLayers.getState().modal).toBe(1);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(useLayers.getState().modal).toBe(0);
  });

  it('closes on a backdrop click but not on a click inside', async () => {
    const user = userEvent.setup();
    render(<ModalDemo />);
    await user.click(screen.getByText('body'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    const backdrop = document.querySelector('.modal');
    if (!backdrop) throw new Error('no backdrop');
    await user.click(backdrop);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});

/** The Toaster as the app has it: under a query client whose /meta says whether error details show. */
function renderToaster(errorDetails = false) {
  const qc = new QueryClient();
  const meta: Schemas['Meta'] = {
    version: 'test',
    signupEnabled: false,
    confirmPassword: false,
    demoMode: false,
    simulation: false,
    assistantEnabled: false,
    features: {
      overview: true,
      assistant: true,
      assistantDigests: true,
      friends: true,
      sharedGroups: true,
      personalThemes: false,
      errorDetails,
    },
    defaults: {},
    currencies: [],
    themes: [],
    translateUrl: '',
  };
  qc.setQueryData(keys.meta, meta);
  return render(
    <QueryClientProvider client={qc}>
      <Toaster />
    </QueryClientProvider>,
  );
}

describe('Toast', () => {
  it('shows queued toasts one after another, cutting the shown one short', () => {
    vi.useFakeTimers();
    try {
      renderToaster();
      act(() => {
        toast('First');
        toast('First'); // repeated: shown once
        toast('Second', { kind: 'error' });
      });
      expect(useToasts.getState().queue).toHaveLength(2);
      act(() => {
        vi.advanceTimersByTime(10);
      });
      expect(screen.getByRole('status').textContent).toBe('First');
      expect(screen.getByRole('status').className).toBe('toast on');
      // a toast is waiting, so the first one is cut short (1.2 s instead of 2.2 s)
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByRole('status').textContent).toBe('First');
      act(() => {
        vi.advanceTimersByTime(200 + 180);
      });
      act(() => {
        vi.advanceTimersByTime(10);
      });
      const err = screen.getByRole('alert');
      expect(err.textContent).toBe('Second');
      expect(err.className).toBe('toast err on');
      // the last one keeps its full time (errors: 5 s)
      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(screen.getByRole('alert').className).toBe('toast err on');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('IconButton', () => {
  it('uses its title as the accessible name', () => {
    render(<IconButton icon="x" title="Close" on />);
    const b = screen.getByRole('button', { name: 'Close' });
    expect(b.className).toBe('ib on');
  });
});

describe('Toast lines', () => {
  it("shows the server's words under a translated sentence as a quieter second line (30.16)", async () => {
    renderToaster();
    act(() => {
      toast('To koliduje z czymś, co już istnieje.\nan account named Travel already exists', { kind: 'error' });
    });
    const alert = await screen.findByRole('alert');
    expect(alert.firstChild?.textContent).toBe('To koliduje z czymś, co już istnieje.');
    expect(alert.querySelector('.toast-sub')?.textContent).toBe('an account named Travel already exists');
  });
});

describe('Toast actions', () => {
  it('runs an action and closes the toast', async () => {
    const undo = vi.fn();
    const user = userEvent.setup();
    renderToaster();
    act(() => {
      toast('Imported 12 transactions', { actions: [{ label: 'Undo', run: undo }] });
    });
    const btn = await screen.findByRole('button', { name: 'Undo' });
    expect(screen.getByRole('status').className).toContain('act');
    await user.click(btn);
    expect(undo).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(useToasts.getState().queue).toHaveLength(0);
    });
  });
});

describe('Toast details (30.20)', () => {
  const conflict = () =>
    new ApiError({
      type: '/problems/conflict',
      title: 'Conflict',
      status: 409,
      code: 'conflict',
      detail: 'an account named Travel already exists',
      instance: '/api/v1/accounts',
      requestId: 'req-123',
    });

  it('has no (i) while Show error details is off, nor for a sentence of the app itself', async () => {
    renderToaster(false);
    act(() => {
      errorToast(conflict());
    });
    expect((await screen.findByRole('alert')).textContent).toContain('an account named Travel already exists');
    expect(screen.queryByRole('button', { name: 'Error details' })).toBeNull();
    expect(useToasts.getState().queue[0]?.details?.requestId).toBe('req-123');
  });

  it("shows the error's code, status, request id, time and the server's words, and copies them", async () => {
    const user = userEvent.setup(); // with a clipboard of its own
    renderToaster(true);
    act(() => {
      errorToast('just words');
    });
    // a sentence of the app's own: nothing more to tell
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Error details' })).toBeNull();
    act(() => {
      useToasts.setState({ queue: [] });
      errorToast(conflict());
    });
    const info = await screen.findByRole('button', { name: 'Error details' });
    expect(screen.getByRole('alert').className).toContain('det');
    await user.click(info);
    const bubble = await screen.findByRole('dialog', { name: 'Error details' });
    const text = bubble.textContent;
    for (const part of ['conflict', '409', 'req-123', '/api/v1/accounts', 'an account named Travel already exists'])
      expect(text).toContain(part);
    expect(text).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    expect(await within(bubble).findByText(/Copied/)).toBeTruthy();
    const copied = await navigator.clipboard.readText();
    expect(copied).toContain('Request id: req-123');
    expect(copied).toContain('Code: conflict');
  });

  it('holds while the pointer is on it, and goes a moment after it leaves', () => {
    vi.useFakeTimers();
    try {
      renderToaster(true);
      act(() => {
        errorToast(conflict());
      });
      act(() => {
        vi.advanceTimersByTime(10);
      });
      const alert = screen.getByRole('alert');
      fireEvent.pointerEnter(alert);
      // far past an error's five seconds
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      expect(screen.getByRole('alert').className).toContain('on');
      fireEvent.pointerLeave(alert);
      act(() => {
        vi.advanceTimersByTime(1400);
      });
      expect(screen.getByRole('alert').className).toContain('on');
      act(() => {
        vi.advanceTimersByTime(200 + 180);
      });
      expect(useToasts.getState().queue).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't hold the next toast when one leaves with its details open", async () => {
    const user = userEvent.setup();
    renderToaster(true);
    act(() => {
      errorToast(conflict());
    });
    await user.click(await screen.findByRole('button', { name: 'Error details' }));
    expect(await screen.findByRole('dialog', { name: 'Error details' })).toBeTruthy();
    // gone with its details open (an action of its own, the queue emptied)
    act(() => {
      useToasts.getState().shift();
    });
    await user.unhover(screen.getByRole('status'));
    act(() => {
      toast('Next', { ms: 50 });
    });
    await waitFor(() => {
      expect(useToasts.getState().queue).toHaveLength(0);
    });
  });

  it('says it could not copy on a page without a clipboard (plain http) instead of failing', async () => {
    const user = userEvent.setup();
    renderToaster(true);
    // user-event's own clipboard is installed by setup(); a page that is not secure has none
    const had = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    try {
      act(() => {
        errorToast(conflict());
      });
      await user.click(await screen.findByRole('button', { name: 'Error details' }));
      const bubble = await screen.findByRole('dialog', { name: 'Error details' });
      expect(await within(bubble).findByText("Couldn't copy: select the text instead")).toBeTruthy();
      expect(bubble.textContent).toContain('req-123');
    } finally {
      if (had) Object.defineProperty(navigator, 'clipboard', had);
    }
  });
});
