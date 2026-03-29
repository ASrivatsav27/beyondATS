import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/mongodb'
import { Screening, Jobseeker, Job } from '@/lib/models'
import {
  generateAIScreeningQuestions,
  generateScreeningQuestions,
  scoreTranscript,
  evaluateTranscript,
  generateScreeningSummary,
} from '@/lib/screening/questions'
import {
  createRetellCall,
  createRetellWebCall,
  getRetellCall,
  type DynamicVariables,
} from '@/lib/retell/client'

// GET - Fetch screenings (with optional AI evaluation data)
export async function GET(request: NextRequest) {
  try {
    await connectDB()

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    const jobseekerId = searchParams.get('jobseekerId')
    const jobId = searchParams.get('jobId')
    const status = searchParams.get('status')

    if (id) {
      const screening = await Screening.findById(id)
      if (!screening) {
        return NextResponse.json({ error: 'Screening not found' }, { status: 404 })
      }
      return NextResponse.json(screening)
    }

    const query: any = {}
    if (jobseekerId) query.jobseekerId = jobseekerId
    if (jobId) query.jobId = jobId
    if (status) query.status = status

    const screenings = await Screening.find(query).sort({ createdAt: -1 })
    return NextResponse.json(screenings)
  } catch (error) {
    console.error('GET /api/screenings error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST - Start a new screening call
export async function POST(request: NextRequest) {
  try {
    await connectDB()

    const body = await request.json()
    const { jobseekerId, jobId, phoneNumber, mode = 'phone' } = body

    const jobseeker = await Jobseeker.findById(jobseekerId)
    if (!jobseeker) {
      return NextResponse.json({ error: 'Jobseeker not found' }, { status: 404 })
    }

    let job = null
    if (jobId) {
      job = await Job.findById(jobId)
    }

    // Get the resume text from the Jobseeker record (already extracted client-side during upload)
    const resumeText = jobseeker.resumeText || ''

    // Generate AI-powered questions with resume context (falls back to template if OpenRouter fails)
    let questions: string[]
    try {
      const aiResult = await generateAIScreeningQuestions(jobseeker, job || undefined, resumeText)
      questions = aiResult.questions
    } catch {
      questions = generateScreeningQuestions(jobseeker, job || undefined)
    }

    // Ensure we have exactly 5 questions (pad with generic ones if needed)
    while (questions.length < 5) {
      questions.push('What are your salary expectations and availability for this role?')
    }
    questions = questions.slice(0, 5)

    // Build dynamic variables for Retell LLM (replaces the old agent_override approach)
    const dynamicVariables: DynamicVariables = {
      candidate_name: jobseeker.name || 'there',
      company: job?.company || 'Deet Jobs',
      job_role: job?.title || 'the role',
      question_1: questions[0],
      question_2: questions[1],
      question_3: questions[2],
      question_4: questions[3],
      question_5: questions[4],
      resume_summary: resumeText.substring(0, 500),
      job_description: job?.description?.substring(0, 300) || '',
    }

    // Determine the phone number to call
    const callNumber = phoneNumber || jobseeker.phone || process.env.USER_PHONE!

    // Create screening record with resume & job context snapshot
    const screening = await Screening.create({
      jobseekerId,
      jobId,
      phoneNumber: callNumber,
      questions,
      resumeText: resumeText.substring(0, 5000), // snapshot of resume used
      jobRole: job?.title || '',
      status: 'pending',
    })

    const metadata = {
      screening_id: screening._id.toString(),
      jobseeker_id: jobseekerId,
      job_id: jobId || '',
    }

    try {
      if (mode === 'web') {
        const webCall = await createRetellWebCall({
          dynamicVariables,
          metadata,
        })

        await Screening.findByIdAndUpdate(screening._id, {
          callId: webCall.call_id,
          status: 'in-progress',
        })

        return NextResponse.json({
          screening: { ...screening.toObject(), callId: webCall.call_id, status: 'in-progress' },
          call: webCall,
          questions,
          mode: 'web',
        })
      } else {
        // Phone call — uses dynamic variables for question injection
        const call = await createRetellCall({
          toNumber: callNumber,
          dynamicVariables,
          metadata,
        })

        await Screening.findByIdAndUpdate(screening._id, {
          callId: call.call_id,
          status: 'in-progress',
        })

        return NextResponse.json({
          screening: { ...screening.toObject(), callId: call.call_id, status: 'in-progress' },
          call,
          questions,
          mode: 'phone',
        })
      }
    } catch (retellError: any) {
      console.error('Retell API error:', retellError?.message || retellError)
      // Return screening without call for demo fallback
      return NextResponse.json({
        screening,
        questions,
        mode: 'demo',
        message: 'Call not initiated – using demo mode',
      })
    }
  } catch (error) {
    console.error('POST /api/screenings error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH - Update screening (transcript, scores, evaluation, status check)
export async function PATCH(request: NextRequest) {
  try {
    await connectDB()

    const body = await request.json()
    const { id, transcript, selfEvaluation, action } = body

    const screening = await Screening.findById(id)
    if (!screening) {
      return NextResponse.json({ error: 'Screening not found' }, { status: 404 })
    }

    // ─── Transcript submitted (demo mode or manual) ──────────────
    if (transcript) {
      const jobseeker = await Jobseeker.findById(screening.jobseekerId)
      if (!jobseeker) {
        return NextResponse.json({ error: 'Jobseeker not found' }, { status: 404 })
      }

      // Quick keyword scores first
      const scores = scoreTranscript(transcript, jobseeker, screening.questions)

      // Mark as analyzing while AI evaluation runs
      await Screening.findByIdAndUpdate(id, {
        transcript,
        scores,
        feedback: scores.feedback,
        status: 'analyzing',
      })

      // Run deep AI evaluation (async-safe – awaited here)
      let job = null
      if (screening.jobId) {
        job = await Job.findById(screening.jobId)
      }

      const aiEvaluation = await evaluateTranscript(
        transcript,
        jobseeker,
        screening.questions,
        job || undefined,
        screening.resumeText || jobseeker.resumeText || ''
      )

      // Compute blended overall from AI detailed scores
      const ds = aiEvaluation.detailedScores
      const aiOverall = Math.round(
        ds.technicalDepth * 0.30 +
        ds.communicationClarity * 0.25 +
        ds.problemSolving * 0.20 +
        ds.cultureFit * 0.15 +
        ds.confidence * 0.10
      )

      await Screening.findByIdAndUpdate(id, {
        aiEvaluation,
        scores: { ...scores, overall: aiOverall },
        status: 'completed',
      })

      const updated = await Screening.findById(id)
      return NextResponse.json({
        screening: updated,
        summary: generateScreeningSummary({ ...scores, overall: aiOverall }, jobseeker.name),
      })
    }

    // ─── Self-evaluation update ──────────────────────────────────
    if (selfEvaluation) {
      await Screening.findByIdAndUpdate(id, { selfEvaluation })
    }

    // ─── Check Retell call status ────────────────────────────────
    if (action === 'check-status' && screening.callId) {
      try {
        // Re-read screening to avoid race conditions from concurrent polls
        const freshScreening = await Screening.findById(id)
        if ((freshScreening?.status as string) === 'completed') {
          return NextResponse.json({
            callStatus: 'ended',
            hasTranscript: true,
          })
        }

        const callDetails = await getRetellCall(screening.callId)

        if (callDetails.transcript && (freshScreening?.status as string) !== 'completed') {
          const jobseeker = await Jobseeker.findById(screening.jobseekerId)
          if (jobseeker) {
            const scores = scoreTranscript(callDetails.transcript, jobseeker, screening.questions)

            // Store both flat transcript and structured transcript_object
            await Screening.findByIdAndUpdate(id, {
              transcript: callDetails.transcript,
              transcriptObject: callDetails.transcript_object || [],
              recordingUrl: callDetails.recording_url,
              scores,
              feedback: scores.feedback,
              status: 'analyzing',
              duration: callDetails.end_timestamp && callDetails.start_timestamp
                ? Math.round((callDetails.end_timestamp - callDetails.start_timestamp) / 1000)
                : 0,
            })

            // IMPORTANT: do not run deep AI evaluation inline here.
            // This endpoint is polled by UI and should return quickly so
            // the client can transition to the "Analyzing" state immediately.
            console.log('Transcript saved for screening:', id, '— awaiting async AI evaluation')
          }
        }

        return NextResponse.json({
          callStatus: callDetails.call_status,
          hasTranscript: !!callDetails.transcript,
        })
      } catch (retellError) {
        console.error('Retell status check error:', retellError)
        // Return structured error so frontend can react properly
        return NextResponse.json({
          callStatus: 'error',
          hasTranscript: false,
          error: 'Failed to check call status',
        })
      }
    }

    const updated = await Screening.findById(id)
    return NextResponse.json(updated)
  } catch (error) {
    console.error('PATCH /api/screenings error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
