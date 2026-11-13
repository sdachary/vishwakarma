/**
 * A1 Flex Provisioning API Endpoint
 * Receives encrypted config from portal, runs provisioner, streams logs
 */
import { provisionWithConfig, deprovisionWithConfig } from '../engine/provision-a1-core.mjs';

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const config = await request.json();
    const action = config?.action === 'destruct' ? 'destruct' : 'provision';
    delete config.action;

    // Validate required fields — destruct never touches subnets, it only needs
    // credentials + the compartment + naming that provision used.
    const valid = action === 'destruct'
      ? config?.oci?.privateKey && config?.oci?.compartmentId && config?.instance?.displayName
      : config?.oci?.privateKey && config?.regions?.primary?.subnetId;
    if (!valid) {
      return new Response(JSON.stringify({ error: 'Invalid configuration' }), {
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

    // Start provisioning/deprovisioning in background
    const runner = action === 'destruct' ? deprovisionWithConfig : provisionWithConfig;
    const provisionPromise = runner(config, env, sendLog)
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