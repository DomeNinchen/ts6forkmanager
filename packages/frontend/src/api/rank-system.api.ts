import type { RankFlowImportPreview, RankFlowImportResult, RankSettings, RankSystemView } from '@ts6/common';
import api from './client';

const base = (configId: number, sid: number) => `/servers/${configId}/vs/${sid}/ranks`;

export const rankSystemApi = {
  view: (configId: number, sid: number) => api.get(base(configId, sid)).then((r) => r.data as RankSystemView),
  save: (configId: number, sid: number, body: { enabled: boolean; settings: RankSettings }) =>
    api.put(base(configId, sid), body).then((r) => r.data as RankSystemView),
  importPreview: (configId: number, sid: number) => api.get(`${base(configId, sid)}/flow-import`).then((r) => r.data as RankFlowImportPreview),
  importRun: (configId: number, sid: number) => api.post(`${base(configId, sid)}/flow-import`).then((r) => r.data as RankFlowImportResult),
};
