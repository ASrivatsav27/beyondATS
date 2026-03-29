import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/mongodb'
import { Match, Jobseeker, Job, Screening } from '@/lib/models'
import { matchJobseekerToJobs, matchJobToCandidates, getMatchingMetrics } from '@/lib/matching/engine'
import { learnFromFeedback } from '@/lib/matching/adaptive'

// GET - Fetch matches with optional filtering
export async function GET(request: NextRequest) {
  try {
    await connectDB()
    
    const { searchParams } = new URL(request.url)
    const jobseekerId = searchParams.get('jobseekerId')
    const jobId = searchParams.get('jobId')
    const minScore = searchParams.get('minScore')
    const status = searchParams.get('status')
    const includeDetails = searchParams.get('includeDetails') === 'true'

    const query: any = {}
    if (jobseekerId) query.jobseekerId = jobseekerId
    if (jobId) query.jobId = jobId
    if (minScore) query.matchScore = { $gte: parseInt(minScore) }
    if (status) query.status = status

    const matches = await Match.find(query).sort({ matchScore: -1 }).lean()

    // If includeDetails, fetch related data in bulk (avoids N+1 query slowdown on employer view)
    if (includeDetails) {
      const jobseekerIds = Array.from(new Set(matches.map((m: any) => String(m.jobseekerId)).filter(Boolean)))
      const jobIds = Array.from(new Set(matches.map((m: any) => String(m.jobId)).filter(Boolean)))

      const [jobseekers, jobs, screenings] = await Promise.all([
        Jobseeker.find({ _id: { $in: jobseekerIds } })
          .select('name email location skills')
          .lean(),
        Job.find({ _id: { $in: jobIds } })
          .select('title company description location remote requiredSkills preferredSkills salaryRange experienceLevel experienceYears')
          .lean(),
        Screening.find({ jobseekerId: { $in: jobseekerIds } })
          .select('jobseekerId jobId scores status createdAt duration transcript transcriptObject aiEvaluation')
          .sort({ createdAt: -1 })
          .lean(),
      ])

      const jobseekerMap = new Map(jobseekers.map((j: any) => [String(j._id), j]))
      const jobMap = new Map(jobs.map((j: any) => [String(j._id), j]))

      const screeningByPair = new Map<string, any>()
      const screeningByJobseeker = new Map<string, any>()
      for (const s of screenings as any[]) {
        const jsId = String(s.jobseekerId || '')
        const jId = String(s.jobId || '')
        if (jsId && jId) {
          const pairKey = `${jsId}::${jId}`
          if (!screeningByPair.has(pairKey)) screeningByPair.set(pairKey, s)
        }
        if (jsId && !screeningByJobseeker.has(jsId)) screeningByJobseeker.set(jsId, s)
      }

      const enrichedMatches = matches.map((match: any) => {
        const jsId = String(match.jobseekerId)
        const jId = String(match.jobId)
        const jobseeker = jobseekerMap.get(jsId)
        const job = jobMap.get(jId)
        const screening = screeningByPair.get(`${jsId}::${jId}`) || screeningByJobseeker.get(jsId)

        return {
          ...match,
          jobseeker: jobseeker ? {
            name: jobseeker.name,
            email: jobseeker.email,
            location: jobseeker.location,
            skills: Array.isArray(jobseeker.skills) ? jobseeker.skills.slice(0, 5) : [],
          } : null,
          job: job ? {
            _id: job._id,
            title: job.title,
            company: job.company,
            description: job.description,
            location: job.location,
            remote: job.remote,
            requiredSkills: job.requiredSkills,
            preferredSkills: job.preferredSkills,
            salaryRange: job.salaryRange,
            experienceLevel: job.experienceLevel,
            experienceYears: job.experienceYears,
          } : null,
          latestScreening: screening ? {
            id: screening._id,
            score: screening.scores?.overall ?? 0,
            status: screening.status,
            createdAt: screening.createdAt,
            duration: screening.duration,
            transcript: screening.transcript,
            transcriptObject: screening.transcriptObject,
            aiEvaluation: screening.aiEvaluation,
          } : null,
        }
      })

      return NextResponse.json(enrichedMatches)
    }

    return NextResponse.json(matches)
  } catch (error) {
    console.error('GET /api/matches error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST - Recalculate matches
export async function POST(request: NextRequest) {
  try {
    await connectDB()
    
    const body = await request.json()
    const { jobseekerId, jobId, action } = body

    if (action === 'recalculate-all') {
      // Recalculate all matches
      const jobseekers = await Jobseeker.find()
      const jobs = await Job.find({ status: 'active' })
      
      let totalMatches = 0
      for (const jobseeker of jobseekers) {
        const matches = matchJobseekerToJobs(jobseeker, jobs)
        for (const match of matches) {
          await Match.findOneAndUpdate(
            { jobseekerId: jobseeker._id, jobId: match.jobId },
            {
              jobseekerId: jobseeker._id,
              jobId: match.jobId,
              matchScore: match.matchScore,
              skillMatch: match.skillMatch,
              experienceMatch: match.experienceMatch,
              locationMatch: match.locationMatch,
              salaryMatch: match.salaryMatch,
              reasons: match.reasons,
            },
            { upsert: true }
          )
          totalMatches++
        }
      }

      return NextResponse.json({ 
        success: true, 
        matchesUpdated: totalMatches 
      })
    }

    if (jobseekerId) {
      // Recalculate for specific jobseeker
      const jobseeker = await Jobseeker.findById(jobseekerId)
      if (!jobseeker) {
        return NextResponse.json({ error: 'Jobseeker not found' }, { status: 404 })
      }

      const jobs = await Job.find({ status: 'active' })
      const matches = matchJobseekerToJobs(jobseeker, jobs)
      
      for (const match of matches) {
        await Match.findOneAndUpdate(
          { jobseekerId: jobseeker._id, jobId: match.jobId },
          {
            matchScore: match.matchScore,
            skillMatch: match.skillMatch,
            experienceMatch: match.experienceMatch,
            locationMatch: match.locationMatch,
            salaryMatch: match.salaryMatch,
            reasons: match.reasons,
          },
          { upsert: true }
        )
      }

      return NextResponse.json({ success: true, matches })
    }

    if (jobId) {
      // Recalculate for specific job
      const job = await Job.findById(jobId)
      if (!job) {
        return NextResponse.json({ error: 'Job not found' }, { status: 404 })
      }

      const jobseekers = await Jobseeker.find()
      const matches = matchJobToCandidates(job, jobseekers)
      
      for (const match of matches) {
        await Match.findOneAndUpdate(
          { jobseekerId: match.candidateId, jobId: job._id },
          {
            matchScore: match.matchScore,
            skillMatch: match.skillMatch,
            experienceMatch: match.experienceMatch,
            locationMatch: match.locationMatch,
            salaryMatch: match.salaryMatch,
            reasons: match.reasons,
          },
          { upsert: true }
        )
      }

      return NextResponse.json({ success: true, matches })
    }

    return NextResponse.json({ error: 'jobseekerId or jobId required' }, { status: 400 })
  } catch (error) {
    console.error('POST /api/matches error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH - Update match status (apply, save, invite, reject)
export async function PATCH(request: NextRequest) {
  try {
    await connectDB()
    
    const body = await request.json()
    const { id, jobseekerId, jobId, status, employerNotes } = body

    const query = id 
      ? { _id: id }
      : { jobseekerId, jobId }

    const updates: any = {}
    if (status) updates.status = status
    if (employerNotes !== undefined) updates.employerNotes = employerNotes

    const match = await Match.findOneAndUpdate(
      query,
      { $set: updates },
      { new: true }
    )

    if (!match) {
      return NextResponse.json({ error: 'Match not found' }, { status: 404 })
    }

    // Trigger adaptive weight learning on invite/reject
    if (status === 'invited' || status === 'rejected') {
      try {
        const jobId = match.jobId?.toString()
        if (jobId) {
          learnFromFeedback(
            jobId,
            {
              skillMatch: match.skillMatch || 0,
              experienceMatch: match.experienceMatch || 0,
              locationMatch: match.locationMatch || 0,
              salaryMatch: match.salaryMatch || 0,
            },
            status as 'invited' | 'rejected'
          )
        }
      } catch (e) {
        console.error('Adaptive learning error:', e)
      }
    }

    return NextResponse.json(match)
  } catch (error) {
    console.error('PATCH /api/matches error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
