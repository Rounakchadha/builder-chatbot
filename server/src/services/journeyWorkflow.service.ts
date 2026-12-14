import { env } from '../config/env';
import { logger } from '../lib/logger';
import { finfinityClient } from './finfinityClient';

/**
 * Keeps Bitsflow's own journey state (`current_page`) in sync with wherever our chat flow actually
 * is, by calling their journeyWorkflow API right after each real milestone call we already make
 * (lead creation, updatelead, getcustomeroffers, offer/tenure selection, etc.) — see
 * CIS_Finfinity_API_Sequence_With_JourneyWorkflow.txt (2026-12-07) for the full per-product
 * sequence this mirrors. Direct instruction: we're not building any resume-link/handoff UI off the
 * back of this — just feeding Bitsflow's own state machine so THEY know which step the customer
 * last reached, in case their side ever needs to continue the journey from there.
 *
 * Response shape is unconfirmed (no live example was in the doc) — `advance` doesn't try to detect
 * a target page or stop early, it just fires the documented number of hits and logs every raw
 * response so real behavior is visible from the first live test.
 */
export interface JourneyWorkflowService {
  /** Fires `hits` sequential journeyWorkflow calls for this lead. Never throws — each call is
   * caught and logged individually so one failure doesn't block the rest, and the whole thing never
   * blocks or fails the customer-facing path it's called from (same "fire and forget, log on
   * failure" discipline as runOwnHlBreComparison/maybeSendRmSummaryEmail elsewhere in this repo). */
  advance(leadId: number, token: string | undefined, hits?: number): Promise<void>;
  /** POST /leadflow/getwebpage — added 2026-12-14, the final call in each product's documented
   * sequence (CIS_Finfinity_API_Sequence_PROD_Full.pdf). Per direct instruction: this does NOT
   * redirect the customer anywhere on our side — it only tells Bitsflow's own backend which page to
   * take the customer/RM to in their FRM journey, same "just feed their state machine" scope as
   * `advance` above. Never throws, same fire-and-forget discipline. */
  getWebPage(leadId: number, token: string | undefined): Promise<void>;
}

class MockJourneyWorkflowService implements JourneyWorkflowService {
  async advance(): Promise<void> {
    // No-op — nothing real to sync without a real backend configured.
  }
  async getWebPage(): Promise<void> {
    // No-op — nothing real to sync without a real backend configured.
  }
}

class RealJourneyWorkflowService implements JourneyWorkflowService {
  async advance(leadId: number, token: string | undefined, hits = 1): Promise<void> {
    for (let hit = 1; hit <= hits; hit++) {
      try {
        const response = await finfinityClient.post(
          '/leadflow/journeyWorkflow',
          { leadId, source_type: 'Web', go_back: 'N', coapp: 'N', lender: 'N', document_flag: 'Y' },
          { token },
        );
        logger.info({ event: 'journey_workflow_advance', leadId, hit, hits, response }, 'journeyWorkflow call succeeded');
      } catch (err) {
        logger.error({ err, event: 'journey_workflow_advance_failed', leadId, hit, hits }, 'journeyWorkflow call failed — never blocks the customer-facing path');
      }
    }
  }

  async getWebPage(leadId: number, token: string | undefined): Promise<void> {
    try {
      const response = await finfinityClient.post('/leadflow/getwebpage', { leadid: leadId }, { token });
      logger.info({ event: 'journey_get_webpage', leadId, response }, 'getwebpage call succeeded');
    } catch (err) {
      logger.error({ err, event: 'journey_get_webpage_failed', leadId }, 'getwebpage call failed — never blocks the customer-facing path');
    }
  }
}

const configuredJourneyWorkflowService: JourneyWorkflowService = env.FINFINITY_API_BASE_URL ? new RealJourneyWorkflowService() : new MockJourneyWorkflowService();
const sandboxJourneyWorkflowService: JourneyWorkflowService = new MockJourneyWorkflowService();

/** Same per-call sandbox routing as every other service here — a sandbox identity's lead has no
 * real leadId/token to send, so just no-op for it (gated by the same `MOCK-` leadId prefix
 * lead.service.ts's updateLead/setOfferTenure already use). `leadId` here is the real numeric
 * Finfinity lead id (not our local string id), so callers pass BOTH: the string builderLeadId to
 * decide sandbox routing, and the parsed number to actually send. */
export const journeyWorkflowService = {
  advance: (builderLeadId: string, leadId: number, token: string | undefined, hits?: number) =>
    (builderLeadId.startsWith('MOCK-') ? sandboxJourneyWorkflowService : configuredJourneyWorkflowService).advance(leadId, token, hits),
  getWebPage: (builderLeadId: string, leadId: number, token: string | undefined) =>
    (builderLeadId.startsWith('MOCK-') ? sandboxJourneyWorkflowService : configuredJourneyWorkflowService).getWebPage(leadId, token),
};
