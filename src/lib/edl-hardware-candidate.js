const CANDIDATE_SCHEMA = "com.ls.androiddrvicehelper.edl-hardware-candidate";

function cleanValue(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function oneValue(value) {
  const cleaned = cleanValue(value);
  return cleaned ? [cleaned] : [];
}

export function buildEdlHardwareCandidate({ modelCode, facts } = {}) {
  const code = cleanValue(modelCode)?.toUpperCase();
  if (!code || !/^[A-Z0-9_]+$/.test(code) || !facts || typeof facts !== "object") return null;

  const rules = {};
  const hwids = oneValue(facts.hwid);
  const boardIds = oneValue(facts.boardId);
  const chipIds = oneValue(facts.chipId);
  const edlChipIds = oneValue(facts.edlChipId);
  if (hwids.length > 0) rules.hwids = hwids;
  if (boardIds.length > 0) rules.boardIds = boardIds;
  if (chipIds.length > 0) rules.chipIds = chipIds;
  if (edlChipIds.length > 0) rules.edlChipIds = edlChipIds;
  if (Object.keys(rules).length === 0) return null;

  const firehoseObservation = {};
  for (const [key, value] of [
    ["hwid", facts.hwid],
    ["boardId", facts.boardId],
    ["chipId", facts.chipId],
    ["storageType", facts.storageType],
    ["sectorSize", facts.sectorSize],
    ["numLuns", facts.numLuns],
  ]) {
    const cleaned = cleanValue(value);
    if (cleaned !== null) firehoseObservation[key] = cleaned;
  }

  return {
    schema: CANDIDATE_SCHEMA,
    schemaVersion: 1,
    verificationStatus: "candidate-only",
    readWriteAuthorized: false,
    modelCode: code,
    firehoseMatch: rules,
    observations: {
      edlDiscovery: edlChipIds.length > 0 ? { edlChipId: edlChipIds[0] } : {},
      firehose: firehoseObservation,
    },
    warning: "仅为当前失败探测采集的候选值，不代表机型已验证；必须人工复核来源与标识语义后才能写入正式支持矩阵。",
  };
}

export function serializeEdlHardwareCandidate(candidate) {
  if (!candidate || candidate.verificationStatus !== "candidate-only" || candidate.readWriteAuthorized !== false) {
    throw new TypeError("9008 硬件候选配置无效");
  }
  return JSON.stringify(candidate, null, 2);
}
