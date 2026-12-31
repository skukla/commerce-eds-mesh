#!/usr/bin/env node

/* global setTimeout */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let ora, chalk;
try {
  ora = require('ora');
} catch {
  ora = (options) => ({
    start: () => {
      console.log(options.text || options);
      return { stop: () => {}, fail: () => {} };
    },
  });
}

try {
  chalk = require('chalk');
} catch {
  chalk = {
    green: (str) => str,
    red: (str) => str,
    yellow: (str) => str,
    blue: (str) => str,
    cyan: (str) => str,
    gray: (str) => str,
    magenta: (str) => str,
    bold: { green: (str) => str, cyan: (str) => str },
  };
}

const format = {
  success: (msg) => chalk.green(`✔ ${msg}`),
  majorSuccess: (msg) => chalk.bold.green(`✅ ${msg}`),
  error: (msg) => chalk.red(`✖ ${msg}`),
  warning: (msg) => chalk.yellow(`⚠ ${msg}`),
  muted: (msg) => chalk.gray(msg),
  deploymentStart: (msg) => chalk.bold.cyan(`🚀 ${msg}`),
  deploymentAction: (msg) => chalk.blue(`🔧 ${msg}`),
  celebration: (msg) => chalk.magenta(`🎉 ${msg}`),
  environment: (env) => env.charAt(0).toUpperCase() + env.slice(1),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function parseArgs(args) {
  const parsed = { params: {} };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const [key, value] = arg.substring(2).split('=');
      parsed[key] = value || true;
    }
  }

  return parsed;
}

function isProdEnvironment(args) {
  return args.prod === true || args.production === true;
}

function getSourceFilesHash() {
  try {
    const resolversDir = path.join(__dirname, '..', 'build', 'resolvers');
    const schemasDir = path.join(__dirname, '..', 'schema');
    const meshConfigPath = path.join(__dirname, '..', 'mesh.config.js');

    let combinedContent = '';

    if (fs.existsSync(meshConfigPath)) {
      combinedContent += fs.readFileSync(meshConfigPath, 'utf8');
    }

    if (fs.existsSync(resolversDir)) {
      const resolverFiles = fs
        .readdirSync(resolversDir)
        .filter((f) => f.endsWith('.js'))
        .sort();

      resolverFiles.forEach((file) => {
        const filePath = path.join(resolversDir, file);
        combinedContent += fs.readFileSync(filePath, 'utf8');
      });
    }

    if (fs.existsSync(schemasDir)) {
      const schemaFiles = fs
        .readdirSync(schemasDir)
        .filter((f) => f.endsWith('.graphql'))
        .sort();

      schemaFiles.forEach((file) => {
        const filePath = path.join(schemasDir, file);
        combinedContent += fs.readFileSync(filePath, 'utf8');
      });
    }

    return crypto.createHash('md5').update(combinedContent).digest('hex');
  } catch {
    return null;
  }
}

function getStoredDeployHash(isProd) {
  try {
    const hashFile = isProd ? '.mesh-deploy-hash-prod' : '.mesh-deploy-hash';
    const hashPath = path.join(__dirname, '..', hashFile);
    return fs.readFileSync(hashPath, 'utf8').trim();
  } catch {
    return null;
  }
}

function storeDeployHash(hash, isProd) {
  const hashFile = isProd ? '.mesh-deploy-hash-prod' : '.mesh-deploy-hash';
  const hashPath = path.join(__dirname, '..', hashFile);
  fs.writeFileSync(hashPath, hash);
}

async function runDeployCommand(
  command,
  description,
  suppressCompletion = false,
  captureOutput = false
) {
  console.log(format.deploymentAction(description));
  await format.sleep(500);

  try {
    if (captureOutput) {
      const output = execSync(command, {
        encoding: 'utf8',
        cwd: process.cwd(),
        stdio: 'pipe',
      });

      if (output.toLowerCase().includes('error:')) {
        console.error(format.error(`${description} failed`));
        console.error(output);
        throw new Error('Mesh update failed with errors');
      }

      if (output.trim()) {
        console.log(output);
      }
    } else {
      execSync(command, { stdio: 'inherit', cwd: process.cwd() });
    }

    if (!suppressCompletion) {
      console.log(format.success(`${description} completed`));
    }
    return true;
  } catch (error) {
    const errorMessage = error.stdout || error.stderr || error.message;
    console.error(format.error(`${description} failed`));

    if (errorMessage) {
      console.error(format.muted('Error details:'));
      console.error(errorMessage);
    }

    throw new Error(`${description} failed`);
  }
}

function checkMeshStatus(statusOutput) {
  if (statusOutput.includes('Mesh provisioned successfully')) {
    return 'success';
  }

  const lowerOutput = statusOutput.toLowerCase();
  if (
    (lowerOutput.includes('failed') || lowerOutput.includes('error')) &&
    !lowerOutput.includes('deprecationwarning') &&
    !lowerOutput.includes('update available') &&
    !lowerOutput.includes('timeoutnanwarning')
  ) {
    return 'failed';
  }

  if (
    statusOutput.includes('Currently provisioning') ||
    statusOutput.includes('provisioning') ||
    statusOutput.includes('Provisioning') ||
    statusOutput.includes('Wait a few minutes')
  ) {
    return 'provisioning';
  }

  return 'unknown';
}

async function pollMeshStatus(isProd) {
  const maxTimeout = 10 * 60 * 1000;
  const pollInterval = 30 * 1000;
  const maxAttempts = Math.ceil(maxTimeout / pollInterval);

  const spinner = ora({
    text: format.muted('Provisioning mesh...'),
    spinner: 'dots',
  }).start();

  await format.sleep(5000);

  let attempts = 0;
  while (attempts < maxAttempts) {
    attempts++;

    try {
      if (attempts > 1) {
        await format.sleep(pollInterval);
        spinner.text = format.muted(`Provisioning mesh... (attempt ${attempts}/${maxAttempts})`);
      }

      const statusCommand = isProd
        ? 'echo | aio api-mesh:status --prod 2>&1'
        : 'echo | aio api-mesh:status 2>&1';

      const statusOutput = execSync(statusCommand, {
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 15000,
        shell: true,
      });

      const status = checkMeshStatus(statusOutput);

      if (status === 'success') {
        spinner.stop();
        console.log(format.success('Mesh provisioned successfully'));
        return true;
      }

      if (status === 'failed') {
        spinner.stop();
        console.log(format.error('Mesh deployment failed - check status manually'));
        return false;
      }
    } catch {
      if (attempts >= maxAttempts - 2) {
        spinner.stop();
        console.log(format.warning('Mesh status polling timed out'));
        console.log(format.warning('Mesh update may still be in progress - check manually'));
        return true;
      }
    }
  }

  spinner.stop();
  console.log(format.warning('Mesh deployment timed out (10 minutes)'));
  console.log(format.warning('You may need to check mesh status manually'));
  return true;
}

async function purgeMeshCache(isProd, environment) {
  const cacheCommand = `aio api-mesh:cache:purge -a -c${isProd ? ' --prod' : ''}`;
  try {
    await runDeployCommand(cacheCommand, `Purging mesh cache in ${environment}`);
  } catch {
    console.log(format.warning('Cache purge failed, proceeding with mesh update anyway'));
  }
}

async function updateMeshConfiguration(isProd, environment) {
  const meshCommand = `echo "y" | aio api-mesh:update mesh.json${isProd ? ' --prod' : ''} 2>&1`;
  await runDeployCommand(meshCommand, `Updating mesh configuration in ${environment}`, true, true);
  return true;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const isProd = isProdEnvironment(args);
  const environment = format.environment(isProd ? 'production' : 'staging');

  if (args.help) {
    console.log(`
Usage: npm run update [options]

Options:
  --help          Show this help message
  --prod          Deploy to production environment
  --force         Force update even if no changes detected
  --skip-check    Skip change detection and always deploy
  --skip-cache    Skip cache purge step

This script updates the Adobe API Mesh configuration in the
specified environment and waits for provisioning to complete.

Change detection: Compares source files (schemas & resolvers) to detect changes.
Use --skip-check to bypass this and always deploy.
    `);
    return;
  }

  console.log(format.deploymentStart(`Mesh deployment started (${environment})`));
  console.log();
  await format.sleep(500);

  try {
    const currentHash = getSourceFilesHash();
    const storedHash = getStoredDeployHash(isProd);

    if (!args.force && !args['skip-check'] && currentHash === storedHash) {
      console.log(
        format.muted(`No changes detected in source files since last ${environment} deployment`)
      );
      console.log(format.success('Deployment skipped (use --force to redeploy)'));
      return;
    }

    console.log(format.muted('Rebuilding mesh configuration...'));
    execSync('npm run build -- --force', { stdio: 'inherit' });
    console.log();

    if (!args['skip-cache']) {
      await purgeMeshCache(isProd, environment);
      console.log();
    }

    await updateMeshConfiguration(isProd, environment);

    const success = await pollMeshStatus(isProd);

    if (success) {
      if (currentHash) {
        storeDeployHash(currentHash, isProd);
      }

      console.log();
      console.log(format.celebration(`Mesh deployed successfully to ${environment}!`));
    } else {
      console.log(format.error('Mesh deployment may have failed'));
      console.log(format.muted('Run "npm run status" to check current status'));
      process.exit(1);
    }
  } catch (error) {
    console.error(format.error(`Deployment failed: ${error.message}`));
    if (error.stack && args.verbose) {
      console.error(format.muted(error.stack));
    }
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(format.error(`Error: ${error.message}`));
    process.exit(1);
  });
}

module.exports = { pollMeshStatus, checkMeshStatus };
