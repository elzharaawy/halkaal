import { type Approval } from '@tably/domain';
import { Button, cn, Input, Modal, ModalContent, PinPad } from '@tably/ui';
import { Lock } from 'lucide-react';
import { useContext, useState } from 'react';
import { ApiError } from './api';
import { ShellContext } from './shell';

/**
 * Manager approval (design: terminal-07-manager-override): a reason, and when the signed-in person
 * may not do it themselves, a manager's PIN. `onConfirm` does the work; its errors show here.
 * `note` says what confirming does (the design's "Posted to the ledger as a reversal" only fits refunds).
 */
export function ApprovalDialog({
  title,
  description,
  reasons,
  needsApproval,
  confirmLabel,
  note = 'Recorded with this reason, who asked and who approved.',
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  reasons: readonly string[];
  needsApproval: boolean;
  confirmLabel: string;
  note?: string;
  onConfirm: (reason: string, approval?: Approval) => Promise<void>;
  onClose: () => void;
}) {
  const { staff, me } = useContext(ShellContext);
  const approvers = staff.filter((s) => s.canApprove && s.membershipId !== me?.membershipId);
  const [choice, setChoice] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [approverId, setApproverId] = useState(approvers[0]?.membershipId ?? '');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approver = approvers.find((a) => a.membershipId === approverId);
  const reason = choice === 'Other' ? other.trim() : (choice ?? '');
  const ready = reason !== '' && (!needsApproval || (approver && pin.length >= 4)) && !busy;

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason, needsApproval ? { membershipId: approverId, pin } : undefined);
    } catch (e) {
      setPin('');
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
            <h3 className="text-title-sm font-semibold">Reason</h3>
            <div role="radiogroup" aria-label="Reason" className="grid gap-1">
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
                      ? 'border-danger bg-danger-soft'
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
                    key={`${approverId}:${error ?? ''}`}
                    length={4}
                    label={`${approver?.displayName ?? 'Manager'} (Manager) PIN`}
                    onComplete={setPin}
                    onChange={(p) => p.length < 4 && setPin('')}
                    error={error}
                    disabled={busy}
                  />
                  {pin.length >= 4 ? <p className="text-body text-success">PIN entered</p> : null}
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
          <Button variant="destructive" size="lg" disabled={!ready} onClick={() => void confirm()}>
            {confirmLabel}
          </Button>
        </div>
      </ModalContent>
    </Modal>
  );
}
