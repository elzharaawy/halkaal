import { newId, PIN_MAX_LENGTH, PIN_MIN_LENGTH, type ApprovalPermission } from '@tably/domain';
import { Button, cn, Input, Modal, ModalContent, PinPad } from '@tably/ui';
import { Lock } from 'lucide-react';
import { useContext, useState, type ReactNode } from 'react';
import { ApiError } from './api';
import type { GivenApproval } from './offline';
import { ShellContext } from './shell';

/**
 * Manager approval (design: terminal-07-manager-override): a reason, and when the signed-in person
 * may not do it themselves, a manager's PIN. `onConfirm` does the work; its errors show here.
 * `note` says what confirming does (the design's "Posted to the ledger as a reversal" only fits refunds).
 */
export function ApprovalDialog({
  title,
  description,
  reasons = [],
  needsApproval,
  permission = 'orders:void',
  confirmLabel,
  note = 'Recorded with this reason, who asked and who approved.',
  reason: fixed,
  offline = false,
  destructive = true,
  owedBy,
  children,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  reasons?: readonly string[];
  needsApproval: boolean;
  /** What the manager must be allowed to do: only those who are can be chosen. */
  permission?: ApprovalPermission;
  confirmLabel: string;
  note?: string;
  /** The reason when it is already known: nothing to choose. */
  reason?: string;
  /** Working offline: the PIN is checked later, and a manager who is signed in enters theirs too. */
  offline?: boolean;
  /** Giving something free or recording an expense is not a warning. */
  destructive?: boolean;
  /** Whose own account it is about: nobody approves their own, so they are not offered (the server refuses it too). */
  owedBy?: { name: string; membershipIds: readonly string[] };
  /** More to choose, above the reasons. */
  children?: ReactNode;
  /** `commandId` stays the same while the dialog is open, so asking again after a lost answer changes nothing twice. */
  onConfirm: (
    reason: string,
    approval: GivenApproval | undefined,
    commandId: string,
  ) => Promise<void>;
  onClose: () => void;
}) {
  const { staff, me } = useContext(ShellContext);
  const approvers = staff.filter(
    (s) =>
      (s.approves ? s.approves.includes(permission) : s.canApprove) &&
      !owedBy?.membershipIds.includes(s.membershipId) &&
      (offline || s.membershipId !== me?.membershipId),
  );
  const [commandId] = useState(newId);
  const [choice, setChoice] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [approverId, setApproverId] = useState(approvers[0]?.membershipId ?? '');
  const [pin, setPin] = useState('');
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approver = approvers.find((a) => a.membershipId === approverId);
  const reason = fixed ?? (choice === 'Other' ? other.trim() : (choice ?? ''));
  const ready =
    reason !== '' && (!needsApproval || (approver && pin.length >= PIN_MIN_LENGTH)) && !busy;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(
        reason,
        needsApproval && approver
          ? { membershipId: approver.membershipId, pin, name: approver.displayName }
          : undefined,
        commandId,
      );
    } catch (e) {
      setPin('');
      setTries((n) => n + 1);
      setError(e instanceof ApiError ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onOpenChange={(o) => !o && onClose()}>
      <ModalContent
        title={
          <span className="flex items-center gap-1.5">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Lock className="size-2.5" aria-hidden />
            </span>
            {needsApproval ? 'Manager approval needed' : title}
          </span>
        }
        description={needsApproval ? `${title} · ${description}` : description}
        className="max-w-104 gap-2.5"
      >
        <div className={cn('grid gap-3', needsApproval && 'grid-cols-[1fr_auto]')}>
          <div className="grid content-start gap-1">
            {children}
            <h3 className="text-title-sm font-semibold">Reason</h3>
            {fixed ? <p className="text-body-lg">{fixed}</p> : null}
            <div role="radiogroup" aria-label="Reason" className="grid gap-1" hidden={!!fixed}>
              {[...reasons, 'Other'].map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={choice === r}
                  onClick={() => setChoice(r)}
                  className={cn(
                    'flex h-6 items-center rounded-lg border-2 px-2 text-left text-body-lg transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                    choice === r
                      ? destructive
                        ? 'border-danger bg-danger-soft'
                        : 'border-primary bg-primary-soft'
                      : 'border-border bg-surface hover:bg-muted',
                  )}
                >
                  {r}
                </button>
              ))}
            </div>
            {choice === 'Other' ? (
              <Input
                aria-label="Other reason"
                placeholder="Type the reason"
                value={other}
                maxLength={200}
                autoFocus
                onChange={(e) => setOther(e.target.value)}
              />
            ) : null}
            <p className="text-body text-muted-foreground">{note}</p>
            {owedBy ? (
              <p className="text-body text-muted-foreground">
                {owedBy.name} cannot approve their own.
              </p>
            ) : null}
            {offline && needsApproval ? (
              <p className="text-body text-warning">
                Working offline: the PIN is checked when the Relay is back. If it is wrong, this is
                not saved and managers are told, here and in HQ.
              </p>
            ) : null}
          </div>
          {needsApproval ? (
            <div className="grid content-start justify-items-center gap-1">
              {approvers.length === 0 ? (
                <p className="max-w-36 text-body-lg text-danger">
                  No manager can sign in on this terminal. Ask one to add a PIN in HQ.
                </p>
              ) : (
                <>
                  {approvers.length > 1 ? (
                    <div role="radiogroup" aria-label="Manager" className="flex flex-wrap gap-0.5">
                      {approvers.map((a) => (
                        <Button
                          key={a.membershipId}
                          size="sm"
                          variant={a.membershipId === approverId ? 'primary' : 'outline'}
                          role="radio"
                          aria-checked={a.membershipId === approverId}
                          onClick={() => {
                            setApproverId(a.membershipId);
                            setPin('');
                          }}
                        >
                          {a.displayName}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  <PinPad
                    key={`${approverId}:${tries}`}
                    minLength={PIN_MIN_LENGTH}
                    length={PIN_MAX_LENGTH}
                    label={`${approver?.displayName ?? 'Manager'} (Manager) PIN`}
                    onChange={setPin}
                    error={error}
                    disabled={busy}
                  />
                </>
              )}
            </div>
          ) : error ? (
            <p role="alert" className="text-body-lg text-danger">
              {error}
            </p>
          ) : null}
        </div>
        <div className="-mx-3 -mb-3 flex justify-end gap-1 border-t px-3 py-2">
          <Button variant="ghost" size="lg" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={destructive ? 'destructive' : 'primary'}
            size="lg"
            disabled={!ready}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </Button>
        </div>
      </ModalContent>
    </Modal>
  );
}
