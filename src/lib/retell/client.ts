import Retell from 'retell-sdk'

const RETELL_API_KEY = process.env.RETELL_API_KEY!
const RETELL_AGENT_ID = process.env.RETELL_AGENT_ID || 'agent_00311b58a3f3c5056643d7fcee'
const TWILIO_PHONE = process.env.TWILIO_PHONE || '+14642628169'

/* ====================================================================
   Singleton Retell client (retell-sdk)
   ==================================================================== */

const client = new Retell({ apiKey: RETELL_API_KEY })

/* ====================================================================
   Types
   ==================================================================== */

export interface RetellCallResponse {
  call_id: string
  agent_id: string
  call_status: string
  start_timestamp?: number
  end_timestamp?: number
  transcript?: string
  transcript_object?: { role: string; content: string }[]
  recording_url?: string
  call_analysis?: Record<string, any>
  metadata?: Record<string, string>
}

export interface DynamicVariables {
  candidate_name: string
  company: string
  job_role: string
  question_1: string
  question_2: string
  question_3: string
  question_4: string
  question_5: string
  resume_summary?: string
  job_description?: string
}

export interface CreateCallOptions {
  toNumber: string
  dynamicVariables: DynamicVariables
  metadata?: Record<string, string>
}

/* ====================================================================
   Create a Retell phone call  (via retell-sdk)
   Uses retell_llm_dynamic_variables for question injection
   ==================================================================== */

export async function createRetellCall(
  options: CreateCallOptions
): Promise<RetellCallResponse> {
  const call = await client.call.createPhoneCall({
    from_number: TWILIO_PHONE,
    to_number: options.toNumber,
    override_agent_id: RETELL_AGENT_ID,
    retell_llm_dynamic_variables: options.dynamicVariables as unknown as Record<string, unknown>,
    metadata: options.metadata,
  })

  return {
    call_id: call.call_id,
    agent_id: call.agent_id,
    call_status: call.call_status,
    metadata: call.metadata as Record<string, string> | undefined,
  }
}

/* ====================================================================
   Create a Retell web call  (browser-based, via retell-sdk)
   ==================================================================== */

export async function createRetellWebCall(
  options: {
    dynamicVariables: DynamicVariables
    metadata?: Record<string, string>
  }
): Promise<{ access_token: string; call_id: string }> {
  const webCall = await client.call.createWebCall({
    agent_id: RETELL_AGENT_ID,
    retell_llm_dynamic_variables: options.dynamicVariables as unknown as Record<string, unknown>,
    metadata: options.metadata,
  })

  return {
    access_token: webCall.access_token,
    call_id: webCall.call_id,
  }
}

/* ====================================================================
   Get call details  (via retell-sdk)
   ==================================================================== */

export async function getRetellCall(callId: string): Promise<RetellCallResponse> {
  const call = await client.call.retrieve(callId)

  return {
    call_id: call.call_id,
    agent_id: call.agent_id,
    call_status: call.call_status,
    start_timestamp: call.start_timestamp,
    end_timestamp: call.end_timestamp,
    transcript: call.transcript,
    transcript_object: call.transcript_object as unknown as { role: string; content: string }[],
    recording_url: call.recording_url,
    call_analysis: call.call_analysis as Record<string, any> | undefined,
    metadata: call.metadata as Record<string, string> | undefined,
  }
}

/* ====================================================================
   List recent calls  (via retell-sdk)
   ==================================================================== */

export async function listRetellCalls(limit = 10): Promise<RetellCallResponse[]> {
  const calls = await client.call.list({ limit })

  return calls.map(call => ({
    call_id: call.call_id,
    agent_id: call.agent_id,
    call_status: call.call_status,
    start_timestamp: call.start_timestamp,
    end_timestamp: call.end_timestamp,
    transcript: call.transcript,
    transcript_object: call.transcript_object as unknown as { role: string; content: string }[],
    recording_url: call.recording_url,
    call_analysis: call.call_analysis as Record<string, any> | undefined,
    metadata: call.metadata as Record<string, string> | undefined,
  }))
}
