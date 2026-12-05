import { act, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ApiError } from '../api/client';
import { withMeta } from '../test/meta';
import { ErrorInfo } from './ErrorInfo';
import { ErrorText, useErrorState } from './ErrorText';

const gone = () =>
  new ApiError({
    type: '/problems/not_found',
    title: 'Not found',
    status: 404,
    code: 'not_found',
    detail: 'goal not found',
    instance: '/api/v1/goals/7',
    requestId: 'req-404',
  });

describe('ErrorText (30.20)', () => {
  it("draws the error's sentence, and its (i) only while Show error details is on", async () => {
    const { unmount } = withMeta(<ErrorText error={gone()} />);
    expect(screen.getByText('goal not found').className).toBe('set-err');
    expect(screen.queryByRole('button', { name: 'Error details' })).toBeNull();
    unmount();

    withMeta(<ErrorText error={gone()} text="Couldn't save the goal: goal not found" as="div" role="alert" />, {
      errorDetails: true,
    });
    const alert = screen.getByRole('alert');
    expect(alert.tagName).toBe('DIV');
    expect(alert.textContent).toContain("Couldn't save the goal");
    await userEvent.click(within(alert).getByRole('button', { name: 'Error details' }));
    const bubble = await screen.findByRole('dialog', { name: 'Error details' });
    expect(bubble.textContent).toContain('req-404');
    expect(bubble.textContent).toContain('/api/v1/goals/7');
  });
});

describe('useErrorState (30.20)', () => {
  it("keeps an error's details, and none for a sentence of the form's own", () => {
    const { result } = renderHook(() => useErrorState());
    expect(result.current[0]).toBe('');
    expect(result.current[2]).toBeNull();
    act(() => {
      result.current[1](gone());
    });
    expect(result.current[0]).toBe('goal not found');
    expect(result.current[2]).toMatchObject({ code: 'not_found', requestId: 'req-404' });
    act(() => {
      result.current[1](gone(), 'Goal 7: goal not found');
    });
    expect(result.current[0]).toBe('Goal 7: goal not found');
    expect(result.current[2]?.requestId).toBe('req-404');
    act(() => {
      result.current[1]('Pick the last day of the goal.');
    });
    expect(result.current[0]).toBe('Pick the last day of the goal.');
    expect(result.current[2]).toBeNull();
    act(() => {
      result.current[1]('');
    });
    expect(result.current).toEqual(['', expect.any(Function), null]);
  });

  it('feeds the (i) beside a form error', async () => {
    function Form() {
      const [error, setError, errorInfo] = useErrorState();
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError(gone());
          }}
        >
          <button type="submit">Save</button>
          <p className="set-err" role="alert">
            {error}
            <ErrorInfo details={errorInfo} />
          </p>
        </form>
      );
    }
    withMeta(<Form />, { errorDetails: true });
    expect(screen.queryByRole('button', { name: 'Error details' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('goal not found');
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Error details' })).toBeTruthy();
  });
});
