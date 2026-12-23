import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { createReadableStreamFromReadable } from '@react-router/node';
import { isbot } from 'isbot';
import type { RenderToPipeableStreamOptions } from 'react-dom/server';
import { renderToPipeableStream } from 'react-dom/server';
import { redactError } from '@tably/domain';
import { ServerRouter, type EntryContext, type HandleErrorFunction } from 'react-router';
import { NonceContext } from './lib/nonce';
import { securityHeaders } from './lib/security';

export const streamTimeout = 5_000;

/**
 * React Router's server entry, plus the public site's headers (phase 7 §11): a strict Content Security Policy with a
 * fresh nonce per page (React Router's own inline scripts carry it; nothing else inline runs), HSTS, nosniff, no
 * framing and a strict referrer policy.
 */
export default function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
) {
  const nonce = randomBytes(16).toString('base64');
  for (const [name, value] of Object.entries(
    securityHeaders(nonce, {
      dev: process.env.NODE_ENV !== 'production',
      humanCheck: Boolean(process.env.TURNSTILE_SITE_KEY),
    }),
  ))
    // A route may ask for a stricter referrer policy (the order status page sends none, its address is a secret).
    if (!(name === 'Referrer-Policy' && responseHeaders.has(name)))
      responseHeaders.set(name, value);
  if (request.method.toUpperCase() === 'HEAD')
    return new Response(null, { status: responseStatusCode, headers: responseHeaders });

  return new Promise((resolve, reject) => {
    let shellRendered = false;
    const userAgent = request.headers.get('user-agent');
    const readyOption: keyof RenderToPipeableStreamOptions =
      (userAgent && isbot(userAgent)) || routerContext.isSpaMode ? 'onAllReady' : 'onShellReady';
    let timeoutId: ReturnType<typeof setTimeout> | undefined = setTimeout(
      () => abort(),
      streamTimeout + 1000,
    );
    const { pipe, abort } = renderToPipeableStream(
      <NonceContext.Provider value={nonce}>
        <ServerRouter context={routerContext} url={request.url} nonce={nonce} />
      </NonceContext.Provider>,
      {
        nonce,
        [readyOption]() {
          shellRendered = true;
          const body = new PassThrough({
            final(callback) {
              clearTimeout(timeoutId);
              timeoutId = undefined;
              callback();
            },
          });
          responseHeaders.set('Content-Type', 'text/html');
          pipe(body);
          resolve(
            new Response(createReadableStreamFromReadable(body), {
              headers: responseHeaders,
              status: responseStatusCode,
            }),
          );
        },
        onShellError(error: unknown) {
          reject(error);
        },
        onError(error: unknown) {
          responseStatusCode = 500;
          if (shellRendered) console.error(redactError(error));
        },
      },
    );
  });
}

/** Errors React Router reports from loaders and actions: logged without any order status link in them. */
export const handleError: HandleErrorFunction = (error, { request }) => {
  if (!request.signal.aborted) console.error(redactError(error));
};
