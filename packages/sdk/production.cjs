const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const prototype = require('./prototype.cjs');
const read = async file => JSON.parse(await fs.readFile(file, 'utf8'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function git(root, args, trim = true) {
  const result = execFileSync('git', args, {cwd:root, encoding:'utf8', timeout:10000, stdio:['ignore','pipe','pipe']});
  return trim ? result.trim() : result;
}
async function approvedBaseline(root, revision) {
  if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision))
    throw Error('Use the full immutable Git commit that recorded actual prototype approval.');
  let approvalBytes, manifest;
  try {
    git(root, ['merge-base','--is-ancestor',revision,'HEAD']);
    if (git(root, ['log','-1','--format=%H',revision,'--','prototype/approval.json']) !== revision)
      throw Error('Choose the commit that recorded approval, not a later implementation commit.');
    approvalBytes = git(root, ['show',revision+':prototype/approval.json']);
    manifest = JSON.parse(git(root, ['show',revision+':matiq-tool.json']));
  } catch (error) {
    throw Error('Retain the original prototype approval commit in this tool history: '+error.message);
  }
  const approval = JSON.parse(approvalBytes);
  if (approval.status !== 'approved' || !approval.approvedBy?.trim() || !approval.approvalText?.trim() ||
      !approval.approvedAt || !/^[0-9a-f]{64}$/.test(approval.digest || ''))
    throw Error('The referenced prototype is not explicitly approved. Obtain actual design approval first.');
  const currentBytes = (await fs.readFile(path.join(root,'prototype/approval.json'),'utf8')).trim();
  if (currentBytes !== approvalBytes)
    throw Error('Preserve the actual prototype approval record; do not replace it with production authorization.');
  const current = await read(path.join(root,'matiq-tool.json'));
  if (current.id !== manifest.id)
    throw Error('Production authorization must refer to this same approved tool ID.');
  return {approval, approvalHash:hash(approvalBytes), id:current.id, version:current.version};
}
async function implementationDigest(root, {shell} = {}) {
  const entries = [["@prototype", await prototype.digest(root,{shell})]];
  for (const name of git(root, ['ls-files','--cached','--others','--exclude-standard','-z'], false).split("\0").filter(Boolean).filter((name,index,all) => all.indexOf(name) === index).sort()) {
    if (name === 'prototype/production.json') continue;
    const file = path.join(root,name);
    if (!(await fs.lstat(file)).isFile()) throw Error('Keep production source files explicit and inside the repository: '+name);
    entries.push([name,hash(await fs.readFile(file))]);
  }
  return hash(JSON.stringify(entries));
}
async function authorize(root, {revision, by, text, shell} = {}) {
  if (!by?.trim() || !text?.trim())
    throw Error('Record the actual owner and explicit production/release instruction; this does not approve a new design.');
  const baseline = await approvedBaseline(root, revision);
  const sourceDigest = await prototype.digest(root, {shell});
  const registration = await read(path.join(root,'prototype/registration.local.json')).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  const built = await read(path.join(root,'prototype/last-build.local.json')).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!registration?.suite || !built || built.sourceDigest !== sourceDigest)
    throw Error('Build/register both current shell previews before recording production implementation authorization.');
  const record = {schema:1, prototypeApprovalCommit:revision, prototypeApprovalHash:baseline.approvalHash,
    prototypeDigest:baseline.approval.digest, id:baseline.id, version:baseline.version,
    authorizedBy:by.trim(), authorizationText:text.trim(), recordedAt:new Date().toISOString(), implementationDigest:await implementationDigest(root,{shell})};
  await fs.writeFile(path.join(root,'prototype/production.json'), JSON.stringify(record,null,2)+'\n');
  return record;
}
async function check(root, {shell} = {}) {
  const record = await read(path.join(root,'prototype/production.json'));
  if (record.schema !== 1 || !record.authorizedBy?.trim() || !record.authorizationText?.trim() || !record.recordedAt)
    throw Error('Record actual production authorization before packaging; never infer design approval from it.');
  const baseline = await approvedBaseline(root, record.prototypeApprovalCommit);
  if (record.prototypeApprovalHash !== baseline.approvalHash || record.prototypeDigest !== baseline.approval.digest ||
      record.id !== baseline.id || record.version !== baseline.version || record.implementationDigest !== await implementationDigest(root,{shell}))
    throw Error('Production authorization is stale. Preserve the approved design baseline, rebuild the implementation and record its existing authorized scope before packaging.');
  return record;
}
async function releaseAuthorization(root, options = {}) {
  try { await fs.access(path.join(root,'prototype/production.json')); }
  catch (error) { if (error.code === 'ENOENT') return prototype.approval(root,options); throw error; }
  return check(root,options);
}
module.exports = {authorize, check, releaseAuthorization};
