/*
 * Copyright (c) 2026, WSO2 LLC. (http://www.wso2.com) All Rights Reserved.
 *
 * WSO2 LLC. licenses this file to you under the Apache License,
 * Version 2.0 (the "License"); you may not use this file except
 * in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied. See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { platformKind } = require('./platformKind');
const constants = require('../../utils/constants');

test('an agent is sent as the Platform API kind AgentProxy', () => {
    assert.strictEqual(platformKind(constants.API_TYPE.AGENT), 'AgentProxy');
});

test('types whose names already match the Platform API pass through unchanged', () => {
    assert.strictEqual(platformKind('RestApi'), 'RestApi');
    assert.strictEqual(platformKind('Mcp'), 'Mcp');
    assert.strictEqual(platformKind('SomethingElse'), 'SomethingElse');
});

test('an empty type is null', () => {
    assert.strictEqual(platformKind(null), null);
    assert.strictEqual(platformKind(undefined), null);
    assert.strictEqual(platformKind(''), null);
});

// The services the mapping is applied in: what the Platform API receives in api.type.

const SERVICES = path.resolve(__dirname, '..');
const SRC = path.resolve(__dirname, '../..');

function stub(modulePath, exports) {
    require.cache[modulePath] = { id: modulePath, filename: modulePath, loaded: true, exports };
}

function loadWithStubs(target, stubs) {
    const paths = Object.keys(stubs);
    for (const p of paths) stub(p, stubs[p]);
    delete require.cache[target];
    try {
        return require(target);
    } finally {
        for (const p of [...paths, target]) delete require.cache[p];
    }
}

const logger = { info() {}, warn() {}, error() {}, debug() {} };

function loadSubscriptionService(published) {
    return loadWithStubs(path.join(SERVICES, 'subscriptionService.js'), {
        [path.join(SRC, 'dao/apiDao.js')]: {},
        [path.join(SRC, 'dao/subscriptionDao.js')]: {
            create: async () => ({ uuid: 'sub-1', status: 'ACTIVE', created_by: 'user-1', token: 'tok' }),
        },
        [path.join(SRC, 'dao/userIdpReferenceDao.js')]: { resolveDisplay: async () => 'idp-user-1' },
        [path.join(SRC, 'db/driver.js')]: {},
        [path.join(SERVICES, 'webhooks/eventPublisher.js')]: {
            publish: async (type, payload) => { published.push({ type, payload }); },
        },
        [path.join(SRC, 'utils/util.js')]: {},
        [path.join(SRC, 'config/logger.js')]: logger,
        [path.join(SRC, 'middlewares/auditLogger.js')]: { logUserAction() {} },
        [path.join(SRC, 'dao/planPricingDao.js')]: {},
        [path.join(SRC, 'dao/billingSubscriptionDao.js')]: {},
        [path.join(SERVICES, 'billing/subscriptionBillingService.js')]: {},
    });
}

test('subscription.created for an agent carries api.type AgentProxy and the agent ref_id', async () => {
    const published = [];
    const service = loadSubscriptionService(published);
    await service.createSubscriptionRecord({
        orgId: 'org-1',
        apiId: 'agent-1',
        apiMetadata: { name: 'Invoice agent', version: 'v1', ref_id: 'proxy-123', type: constants.API_TYPE.AGENT },
        plan: { uuid: 'plan-1', ref_id: 'plan-ref', display_name: 'Gold' },
        createdBy: 'user-1',
    }, {});
    assert.strictEqual(published.length, 1);
    assert.strictEqual(published[0].type, 'subscription.created');
    assert.deepStrictEqual(published[0].payload.api, {
        name: 'Invoice agent', version: 'v1', ref_id: 'proxy-123', type: 'AgentProxy',
    });
});

test('subscription.created for a REST API keeps api.type RestApi', async () => {
    const published = [];
    const service = loadSubscriptionService(published);
    await service.createSubscriptionRecord({
        orgId: 'org-1',
        apiId: 'api-1',
        apiMetadata: { name: 'Orders', version: 'v1', ref_id: 'rest-9', type: 'RestApi' },
        plan: { uuid: 'plan-1' },
        createdBy: 'user-1',
    }, {});
    assert.strictEqual(published[0].payload.api.type, 'RestApi');
});

test('apikey.application_updated for an agent key carries api.type AgentProxy', async () => {
    const published = [];
    const service = loadWithStubs(path.join(SERVICES, 'apiKeyService.js'), {
        [path.join(SRC, 'db/driver.js')]: { withTransaction: async (fn) => fn({}) },
        [path.join(SRC, 'dao/apiKeyDao.js')]: {
            get: async () => ({
                api_uuid: 'agent-1', status: 'ACTIVE', handle: 'k', display_name: 'Key',
                api_key_app_mapping: { app_uuid: 'app-1' },
                api_metadata: { name: 'Invoice agent', version: 'v1', ref_id: 'proxy-123', type: constants.API_TYPE.AGENT },
            }),
            setApplication: async () => true,
        },
        [path.join(SRC, 'dao/apiDao.js')]: {},
        [path.join(SRC, 'dao/applicationDao.js')]: {},
        [path.join(SRC, 'dao/userIdpReferenceDao.js')]: { resolveDisplay: async () => 'idp-user-1' },
        [path.join(SERVICES, 'webhooks/eventPublisher.js')]: {
            publish: async (type, payload) => { published.push({ type, payload }); },
        },
        [path.join(SRC, 'dao/subscriptionDao.js')]: {},
        [path.join(SRC, 'config/logger.js')]: logger,
    });
    await service.removeApplicationAssociation({ orgId: 'org-1', apiId: 'agent-1', keyId: 'key-1', actor: 'user-1' });
    assert.strictEqual(published.length, 1);
    assert.strictEqual(published[0].type, 'apikey.application_updated');
    assert.strictEqual(published[0].payload.api.type, 'AgentProxy');
    assert.strictEqual(published[0].payload.api.ref_id, 'proxy-123');
});

test('deleting an application sends its agent keys as api.type AgentProxy', async () => {
    const published = [];
    const controller = loadWithStubs(path.join(SRC, 'controllers/apiPortalController.js'), {
        [path.join(SRC, 'config/logger.js')]: logger,
        [path.join(SRC, 'utils/util.js')]: { resolveActor: () => 'user-1' },
        [path.join(SRC, 'dao/applicationDao.js')]: {
            getId: async () => ({ uuid: 'app-1' }),
            get: async () => ({ display_name: 'App', handle: 'app' }),
            getKeyMappings: async () => [],
            deleteMappingsByIds: async () => {},
            delete: async () => {},
        },
        [path.join(SERVICES, 'apiKeyService.js')]: {
            list: async () => [{
                uuid: 'key-1', handle: 'k', display_name: 'Key',
                api_metadata: { name: 'Invoice agent', version: 'v1', ref_id: 'proxy-123', type: constants.API_TYPE.AGENT },
            }],
            publishKeyApplicationUpdated: async (orgId, keyId, handle, displayName, api) => { published.push(api); },
        },
        [path.join(SERVICES, 'webhooks/eventPublisher.js')]: { publish: async () => {} },
        [path.join(SRC, 'db/driver.js')]: { withTransaction: async (fn) => fn({}) },
        [path.join(SRC, 'dao/userIdpReferenceDao.js')]: {},
        [path.join(SRC, 'dao/keyManagerDao.js')]: {},
        [path.join(SERVICES, 'oauthTokenService.js')]: {},
        [path.join(SRC, 'middlewares/auditLogger.js')]: { logUserAction() {} },
    });
    const res = { status() { return this; }, send() {}, json() {} };
    await controller.deleteApplication({ orgId: 'org-1', params: { applicationId: 'app' } }, res);
    assert.deepStrictEqual(published, [
        { name: 'Invoice agent', version: 'v1', ref_id: 'proxy-123', type: 'AgentProxy' },
    ]);
});
