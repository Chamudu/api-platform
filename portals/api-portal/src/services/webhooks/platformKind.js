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
'use strict';

const constants = require('../../utils/constants');

// subscription.* and apikey.* events say which artifact they concern in api.type, and the Platform
// API resolves it in the artifact table that kind names, refusing a kind it does not know
// (platform-api/internal/webhook/handlers_apikey.go). The portal's own API types match the
// Platform API's kinds except for agents. An agent without a referenceId has no Platform API
// artifact, and its event is still refused (ref_id is required).
const PLATFORM_KINDS = Object.freeze({
    [constants.API_TYPE.AGENT]: 'AgentProxy',
});

/** The Platform API's artifact kind for a portal API type; null when the type is empty. */
function platformKind(type) {
    if (!type) return null;
    return PLATFORM_KINDS[type] || type;
}

module.exports = { platformKind };
