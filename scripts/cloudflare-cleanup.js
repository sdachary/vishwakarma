const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_KEY = process.env.CLOUDFLARE_API_KEY;

const KEEP_PROD = 5;
const KEEP_PREVIEW = 5;
const MAX_ITERATIONS = 50; // Increased to handle projects with many deployments (e.g., 50 * 20 = 1000 deployments)
const IS_DRY_RUN = process.argv.includes('--dry-run');

async function apiFetch(url, options = {}) {
  const headers = {
    'Authorization': `Bearer ${API_KEY}`,
    'Content-Type': 'application/json',
    ...options.headers,
  };

  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`API call failed: ${res.status} ${res.statusText} - ${errorText}`);
  }
  
  const data = await res.json();
  if (!data.success) {
    throw new Error(data.errors?.[0]?.message || 'API returned success: false');
  }
  return data;
}

async function getAllProjects() {
  console.log('🔍 Fetching all Pages projects from Cloudflare...');
  try {
    const data = await apiFetch(
      `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/pages/projects`
    );
    
    const projects = data.result.map(p => p.name);
    console.log(`✅ Discovered ${projects.length} projects: ${projects.join(', ')}`);
    return projects;
  } catch (e) {
    console.error(`❌ Failed to fetch projects: ${e.message}`);
    return [];
  }
}

async function getDeploymentBatch(project) {
  // Fetch default first page (usually 20-25 deployments)
  const data = await apiFetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/pages/projects/${project}/deployments`
  );
  
  // Sort by created_on descending (newest first) to be safe
  return data.result.sort((a, b) => new Date(b.created_on) - new Date(a.created_on));
}

async function cleanupProject(project) {
  console.log(`\n📦 Project: ${project}`);
  console.log('-------------------------------------------');
  
  let iteration = 1;
  while (iteration <= MAX_ITERATIONS) {
    if (iteration > 1) {
      console.log(`   🔄 Iteration ${iteration}: Checking for remaining deployments...`);
    }

    try {
      const deployments = await getDeploymentBatch(project);
      
      if (!deployments || deployments.length === 0) {
        console.log('   ⚠️ No deployments found.');
        break;
      }

      // We only care about prod/preview environments
      const prod = deployments.filter(d => d.environment === 'production');
      const preview = deployments.filter(d => d.environment === 'preview');

      // Identify which specific IDs we want to KEEP (the newest 5 of each in the current list)
      // Since we re-fetch in each iteration, the "newest 5" will eventually be the global newest 5.
      const keptProdIds = prod.slice(0, KEEP_PROD).map(d => d.id);
      const keptPreviewIds = preview.slice(0, KEEP_PREVIEW).map(d => d.id);
      const keptIds = new Set([...keptProdIds, ...keptPreviewIds]);

      // Identify which deployments in the CURRENT batch should be deleted
      const toDelete = deployments.filter(d => !keptIds.has(d.id));

      if (toDelete.length === 0) {
        console.log(`   ✅ Finished cleanup for ${project} (kept up to ${KEEP_PROD} prod and ${KEEP_PREVIEW} preview).`);
        break;
      }

      console.log(`   🗑️  Pruning ${toDelete.length} deployments in this batch...`);
      if (IS_DRY_RUN) console.log('   ⚠️ DRY RUN: No actual deletions will occur.');

      for (const d of toDelete) {
        try {
          if (!IS_DRY_RUN) {
            await apiFetch(
              `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/pages/projects/${project}/deployments/${d.id}?force=true`,
              { method: 'DELETE' }
            );
          }
          
          const status = IS_DRY_RUN ? '[DRY RUN] Would delete' : 'Deleted';
          console.log(`      ✅ ${status} [${d.environment}]: ${d.id} (${new Date(d.created_on).toLocaleDateString()})`);
        } catch (e) {
          console.error(`      ❌ Error deleting ${d.id}: ${e.message}`);
        }
      }

      // In dry run, we don't need to iterate because nothing was actually deleted
      if (IS_DRY_RUN) break;

      iteration++;
    } catch (e) {
      console.error(`   ❌ Failed to cleanup: ${e.message}`);
      break;
    }
  }

  if (iteration > MAX_ITERATIONS) {
    console.log(`   ⚠️ Reached maximum iterations (${MAX_ITERATIONS}) for project ${project}. Some deployments might remain.`);
  }
}

async function run() {
  if (!ACCOUNT_ID || !API_KEY) {
    console.error('❌ ERROR: CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_KEY is not defined.');
    process.exit(1);
  }

  console.log('🚀 Starting Cloudflare Deployment Cleanup...');
  if (IS_DRY_RUN) console.log('🧪 Mode: DRY RUN');
  console.log(`📅 Timestamp: ${new Date().toISOString()}`);

  const projects = await getAllProjects();
  if (projects.length === 0) {
    console.log('⚠️ No projects found to clean up.');
  } else {
    for (const p of projects) {
      await cleanupProject(p);
    }
  }
  
  console.log('\n🏁 Cleanup complete.');
}

run();
