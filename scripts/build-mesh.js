#!/usr/bin/env node
/* global setTimeout */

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
    bold: { green: (str) => str },
  };
}

const format = {
  success: (msg) => chalk.green(`✔ ${msg}`),
  majorSuccess: (msg) => chalk.green(`✅ ${msg}`),
  error: (msg) => chalk.red(`✖ ${msg}`),
  warning: (msg) => chalk.yellow(`⚠ ${msg}`),
  muted: (msg) => chalk.gray(msg),
  deploymentStart: (msg) => chalk.cyan(`🚀 ${msg}`),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

function combineSchemaFiles() {
  const schemaDir = path.join(__dirname, '..', 'schema');

  if (!fs.existsSync(schemaDir)) {
    return '';
  }

  const schemaFiles = fs
    .readdirSync(schemaDir)
    .filter((file) => file.endsWith('.graphql'))
    .sort();

  let combinedSchema = '';

  for (const file of schemaFiles) {
    const filePath = path.join(schemaDir, file);
    if (fs.existsSync(filePath)) {
      const content = fs.readFileSync(filePath, 'utf8');
      const cleanContent = content
        .split('\n')
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n')
        .trim();

      if (cleanContent) {
        combinedSchema += cleanContent + '\n\n';
      }
    }
  }

  return combinedSchema.trim();
}

function loadUtilityModules() {
  const utilsDir = path.join(__dirname, '..', 'resolvers-src', 'utils');
  const utilities = {};

  if (!fs.existsSync(utilsDir)) {
    return utilities;
  }

  const utilFiles = fs
    .readdirSync(utilsDir)
    .filter((file) => file.endsWith('.js') && !file.includes('facet-mapper'));

  utilFiles.forEach((file) => {
    const moduleName = file.replace('.js', '');
    const modulePath = path.join(utilsDir, file);

    try {
      delete require.cache[require.resolve(modulePath)];
      const moduleExports = require(modulePath);
      utilities[moduleName] = moduleExports;
    } catch (err) {
      console.warn(`Warning: Could not load utility module ${file}: ${err.message}`);
    }
  });

  return utilities;
}

function detectUsedFunctions(content, utilities) {
  const usedFunctions = new Set();
  const toCheck = new Set();

  Object.values(utilities).forEach((module) => {
    Object.keys(module).forEach((funcName) => {
      const patterns = [
        new RegExp(`\\b${funcName}\\s*\\(`, 'g'),
        new RegExp(`\\.map\\(${funcName}\\)`, 'g'),
        new RegExp(`\\.filter\\(${funcName}\\)`, 'g'),
        new RegExp(`\\(${funcName}\\)`, 'g'),
        new RegExp(`\\b${funcName}\\b(?=\\s*[,\\)])`, 'g'),
      ];

      const isUsed = patterns.some((pattern) => pattern.test(content));
      if (isUsed) {
        usedFunctions.add(funcName);
        toCheck.add(funcName);
      }
    });
  });

  const checked = new Set();
  while (toCheck.size > 0) {
    const funcName = toCheck.values().next().value;
    toCheck.delete(funcName);

    if (checked.has(funcName)) continue;
    checked.add(funcName);

    for (const module of Object.values(utilities)) {
      if (module[funcName]) {
        const funcStr = module[funcName].toString();

        Object.values(utilities).forEach((utilModule) => {
          Object.keys(utilModule).forEach((depFuncName) => {
            if (depFuncName !== funcName) {
              const patterns = [
                new RegExp(`\\b${depFuncName}\\s*\\(`, 'g'),
                new RegExp(`\\.${depFuncName}\\b`, 'g'),
                new RegExp(`\\(${depFuncName}\\)`, 'g'),
                new RegExp(`\\b${depFuncName}\\b(?=\\s*[,\\)])`, 'g'),
              ];

              const isUsed = patterns.some((pattern) => pattern.test(funcStr));
              if (isUsed) {
                if (!usedFunctions.has(depFuncName)) {
                  usedFunctions.add(depFuncName);
                  toCheck.add(depFuncName);
                }
              }
            }
          });
        });
        break;
      }
    }
  }

  return usedFunctions;
}

function buildUtilityInjection(usedFunctions, utilities) {
  if (usedFunctions.size === 0) {
    return '';
  }

  let injection = `
// ============================================================================
// INJECTED UTILITY FUNCTIONS - Added during build from resolvers-src/utils/
// ============================================================================
`;

  const functionsByModule = {};

  usedFunctions.forEach((funcName) => {
    for (const [moduleName, module] of Object.entries(utilities)) {
      if (module[funcName]) {
        if (!functionsByModule[moduleName]) {
          functionsByModule[moduleName] = [];
        }
        functionsByModule[moduleName].push(funcName);
        break;
      }
    }
  });

  Object.entries(functionsByModule).forEach(([moduleName, functions]) => {
    injection += `\n// From ${moduleName}.js\n`;

    functions.forEach((funcName) => {
      const func = utilities[moduleName][funcName];
      if (func) {
        let funcStr = func.toString();

        if (funcStr.startsWith('(') || funcStr.startsWith('async (')) {
          funcStr = `const ${funcName} = ${funcStr};`;
        } else if (!funcStr.startsWith('function') && !funcStr.startsWith('async function')) {
          funcStr = `const ${funcName} = ${funcStr};`;
        }

        injection += funcStr + '\n\n';
      }
    });
  });

  return injection;
}

function processResolversWithMappings() {
  const resolversDir = path.join(__dirname, '..', 'resolvers-src');

  if (!fs.existsSync(resolversDir)) {
    return [];
  }

  const processedDir = path.join(__dirname, '..', 'build', 'resolvers');

  const buildDir = path.join(__dirname, '..', 'build');
  if (!fs.existsSync(buildDir)) {
    fs.mkdirSync(buildDir);
  }
  if (!fs.existsSync(processedDir)) {
    fs.mkdirSync(processedDir);
  }
  const processedReferenceDir = path.join(processedDir, 'reference');
  if (!fs.existsSync(processedReferenceDir)) {
    fs.mkdirSync(processedReferenceDir, { recursive: true });
  }

  let facetMappings = {};
  try {
    const mappingsPath = path.join(__dirname, '..', 'config', 'facet-mappings.json');
    if (fs.existsSync(mappingsPath)) {
      facetMappings = JSON.parse(fs.readFileSync(mappingsPath, 'utf8'));
    }
  } catch {
    console.log(format.warning('No facet-mappings.json found, proceeding without URL mappings'));
  }

  const utilities = loadUtilityModules();

  const mainResolverFiles = fs
    .readdirSync(resolversDir)
    .filter(
      (file) => file.endsWith('.js') && !file.includes('template') && !file.includes('utils')
    );

  const referenceDir = path.join(resolversDir, 'reference');
  const referenceResolverFiles = fs.existsSync(referenceDir)
    ? fs
        .readdirSync(referenceDir)
        .filter((file) => file.endsWith('.js'))
        .map((file) => `reference/${file}`)
    : [];

  const resolverFiles = [...mainResolverFiles, ...referenceResolverFiles];

  resolverFiles.forEach((file) => {
    const originalPath = path.join(resolversDir, file);
    const processedPath = path.join(processedDir, file);

    let content = fs.readFileSync(originalPath, 'utf8');

    const usedFunctions = detectUsedFunctions(content, utilities);

    const utilityInjection = buildUtilityInjection(usedFunctions, utilities);

    const injection = `
// ============================================================================
// INJECTED FACET MAPPINGS - Added during build from config/facet-mappings.json
// ============================================================================
const FACET_MAPPINGS = ${JSON.stringify(facetMappings, null, 2)};

// Helper functions for facet mapping
const attributeCodeToUrlKey = (attributeCode) => {
  // Check for explicit mapping
  if (FACET_MAPPINGS.mappings && FACET_MAPPINGS.mappings[attributeCode]) {
    return FACET_MAPPINGS.mappings[attributeCode];
  }
  
  // Apply default transformations
  let urlKey = attributeCode;
  if (FACET_MAPPINGS.defaults) {
    // Remove prefixes
    (FACET_MAPPINGS.defaults.removePrefix || []).forEach(prefix => {
      if (urlKey.startsWith(prefix)) {
        urlKey = urlKey.substring(prefix.length);
      }
    });
    
    // Replace underscores
    if (FACET_MAPPINGS.defaults.replaceUnderscore) {
      urlKey = urlKey.replace(/_/g, '-');
    }
    
    // Convert to lowercase
    if (FACET_MAPPINGS.defaults.toLowerCase) {
      urlKey = urlKey.toLowerCase();
    }
  }
  
  return urlKey;
};

const urlKeyToAttributeCode = (urlKey) => {
  // Find the attribute code for a URL key
  if (FACET_MAPPINGS.mappings) {
    for (const [attributeCode, mappedKey] of Object.entries(FACET_MAPPINGS.mappings)) {
      if (mappedKey === urlKey) {
        return attributeCode;
      }
    }
  }
  
  // If no mapping found, try to reverse the default transformations
  // This is a best-effort approach
  return urlKey.replace(/-/g, '_');
};

${utilityInjection}
// ============================================================================
// ORIGINAL RESOLVER CODE BELOW
// ============================================================================
`;

    fs.writeFileSync(processedPath, injection + content, 'utf8');
  });

  return fs
    .readdirSync(processedDir)
    .filter((file) => file.endsWith('.js') && !file.includes('template') && !file.includes('utils'))
    .sort()
    .map((file) => `./build/resolvers/${file}`);
}

function getMeshSourceHash() {
  try {
    let combinedContent = '';

    const meshConfigPath = path.join(__dirname, '..', 'mesh.config.js');
    if (fs.existsSync(meshConfigPath)) {
      combinedContent += fs.readFileSync(meshConfigPath, 'utf8');
    }

    const schemaDir = path.join(__dirname, '..', 'schema');
    if (fs.existsSync(schemaDir)) {
      const schemaFiles = fs
        .readdirSync(schemaDir)
        .filter((file) => file.endsWith('.graphql'))
        .sort();

      for (const file of schemaFiles) {
        const filePath = path.join(schemaDir, file);
        combinedContent += fs.readFileSync(filePath, 'utf8');
      }
    }

    const resolversDir = path.join(__dirname, '..', 'resolvers-src');
    if (fs.existsSync(resolversDir)) {
      const mainResolverFiles = fs
        .readdirSync(resolversDir)
        .filter(
          (file) => file.endsWith('.js') && !file.includes('template') && !file.includes('utils')
        );

      const referenceDir = path.join(resolversDir, 'reference');
      const referenceResolverFiles = fs.existsSync(referenceDir)
        ? fs.readdirSync(referenceDir).filter((file) => file.endsWith('.js'))
        : [];

      const allResolverFiles = [
        ...mainResolverFiles,
        ...referenceResolverFiles.map((f) => `reference/${f}`),
      ].sort();

      for (const file of allResolverFiles) {
        const filePath = path.join(resolversDir, file);
        combinedContent += fs.readFileSync(filePath, 'utf8');
      }
    }

    const utilsDir = path.join(__dirname, '..', 'resolvers-src', 'utils');
    if (fs.existsSync(utilsDir)) {
      const utilFiles = fs
        .readdirSync(utilsDir)
        .filter((file) => file.endsWith('.js') && !file.includes('facet-mapper'))
        .sort();

      for (const file of utilFiles) {
        const filePath = path.join(utilsDir, file);
        combinedContent += fs.readFileSync(filePath, 'utf8');
      }
    }

    const mappingsPath = path.join(__dirname, '..', 'config', 'facet-mappings.json');
    if (fs.existsSync(mappingsPath)) {
      combinedContent += fs.readFileSync(mappingsPath, 'utf8');
    }

    return crypto.createHash('md5').update(combinedContent).digest('hex');
  } catch (error) {
    console.warn('Hash calculation failed:', error.message);
    return null;
  }
}

function getStoredMeshHash() {
  try {
    const hashPath = path.join(__dirname, '..', '.mesh-build-hash');
    return fs.readFileSync(hashPath, 'utf8').trim();
  } catch {
    return null;
  }
}

function storeMeshHash(hash) {
  const hashPath = path.join(__dirname, '..', '.mesh-build-hash');
  fs.writeFileSync(hashPath, hash);
}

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

async function generateMeshConfig() {
  const spinner = ora({
    text: format.muted('Generating mesh configuration'),
    spinner: 'dots',
  }).start();

  try {
    const meshConfigPath = path.join(__dirname, '..', 'mesh.config.js');

    if (!fs.existsSync(meshConfigPath)) {
      spinner.stop();
      console.log(format.warning('No mesh.config.js found, skipping'));
      return false;
    }

    delete require.cache[require.resolve(meshConfigPath)];
    const meshConfig = require(meshConfigPath);

    if (!meshConfig.meshConfig) {
      throw new Error('mesh.config.js must export a meshConfig object');
    }

    spinner.text = format.muted('Combining GraphQL schema files');
    const combinedSchema = combineSchemaFiles();

    spinner.text = format.muted('Injecting facet mappings into resolvers');
    const resolverFiles = processResolversWithMappings();

    if (combinedSchema) {
      meshConfig.meshConfig.additionalTypeDefs = combinedSchema;
    }
    meshConfig.meshConfig.additionalResolvers = resolverFiles;

    const meshJsonPath = path.join(__dirname, '..', 'mesh.json');
    fs.writeFileSync(meshJsonPath, JSON.stringify(meshConfig, null, 2), 'utf8');

    const written = fs.readFileSync(meshJsonPath, 'utf8');
    JSON.parse(written);

    spinner.stop();
    console.log(format.success('Mesh configuration generated (mesh.json)'));
    console.log(
      format.muted(`  - Combined ${combinedSchema.split('\n').length} lines of GraphQL schema`)
    );
    console.log(format.muted(`  - Processed ${resolverFiles.length} resolvers`));
    console.log(format.muted('  - Injected facet mappings for SEO-friendly URLs'));

    return true;
  } catch (error) {
    spinner.stop();
    console.log(format.error(`Mesh config generation failed: ${error.message}`));
    throw error;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(`
Usage: npm run build [options]

Options:
  --help          Show this help message
  --force         Force rebuild even if no changes detected
  --watch         Watch for changes and rebuild automatically

This script converts mesh.config.js and schema/*.graphql 
files into the mesh.json format required by Adobe API Mesh.
    `);
    return;
  }

  console.log(format.deploymentStart('Build started'));
  console.log();
  await format.sleep(500);

  try {
    const currentHash = getMeshSourceHash();
    const storedHash = getStoredMeshHash();

    if (!args.force && currentHash === storedHash) {
      console.log(format.muted('No changes detected in mesh configuration'));
      console.log(format.success('Build skipped (use --force to rebuild)'));
      return;
    }

    const success = await generateMeshConfig();

    if (success) {
      if (currentHash) {
        storeMeshHash(currentHash);
      }

      console.log();
      console.log(format.majorSuccess('Build completed successfully'));
    }
  } catch (error) {
    console.error(format.error('Build failed:'), error.message);
    if (error.stack && args.verbose) {
      console.error(format.muted(error.stack));
    }
    process.exit(1);
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(format.error('Build failed:'), error.message);
    process.exit(1);
  });
}

module.exports = { generateMeshConfig, getMeshSourceHash };
