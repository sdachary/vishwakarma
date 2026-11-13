/**
 * Multi-Service Provisioning API Endpoint
 * Provisions multiple services across multiple providers
 */
import { provisionMulti } from '../engine/provision-multi-core.mjs';

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const config = await request.json();

    // Validate required fields
    if (!config?.services?.length) {
      return new Response(JSON.stringify({ error: 'No services specified' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // Create readable stream for SSE/logs
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    const sendLog = (msg) => {
      writer.write(encoder.encode(`${msg}\n`));
    };

    // Start provisioning in background
    const provisionPromise = provisionMulti(config, env, sendLog)
      .then(result => {
        sendLog(`RESULT: ${JSON.stringify(result)}`);
        writer.close();
      })
      .catch(err => {
        sendLog(`ERROR: ${err.message}`);
        writer.close();
      });

    // Return stream immediately
    return new Response(readable, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
      }
    });

  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}