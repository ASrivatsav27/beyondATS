'use client'

import { useState, useEffect, useMemo } from 'react'
import { Phone, Search, SlidersHorizontal, MapPin, Wallet, Briefcase, Check, X, ArrowRight, User, Mic } from 'lucide-react'
import ResumeDropzone, { AIResumeInsights } from '../ui/ResumeDropzone'
import ResumePreview from '../ui/ResumePreview'
import SkillAutocomplete from '../ui/SkillAutocomplete'
import SalaryRangeSlider, { SingleSlider } from '../ui/SalaryRangeSlider'
import WorkModeToggle, { LocationSelector, ExperienceSelector } from '../ui/WorkModeToggle'
import MatchingLoader, { CascadeResults } from '../ui/MatchingLoader'
import JobDetailPanel, { ScoreBadge, AnimatedScoreBar } from '../ui/JobDetailPanel'
import ScreeningModal from './ScreeningModal'

interface JobseekerDashboardProps {
  syncData: any
  onJobseekerChange: (id: string | null) => void
  onRefresh: () => void
}

type ViewState = 'upload' | 'preview' | 'profile-builder' | 'matching' | 'results'

export default function JobseekerDashboard({ syncData, onJobseekerChange, onRefresh }: JobseekerDashboardProps) {
  // State
  const [viewState, setViewState] = useState<ViewState>('upload')
  const [jobseeker, setJobseeker] = useState<any>(null)
  const [matches, setMatches] = useState<any[]>([])
  const [screenings, setScreenings] = useState<any[]>([])
  const [isProcessing, setIsProcessing] = useState(false)
  const [showScreeningModal, setShowScreeningModal] = useState(false)
  const [selectedMatch, setSelectedMatch] = useState<any>(null)
  const [selectedJob, setSelectedJob] = useState<any>(null)
  const [resumeInsights, setResumeInsights] = useState<AIResumeInsights | null>(null)
  const [resumeFile, setResumeFile] = useState<File | null>(null)
  const [isFetchingMatches, setIsFetchingMatches] = useState(false)
  const [usingFallbackMatches, setUsingFallbackMatches] = useState(false)
  const [applyingMatchId, setApplyingMatchId] = useState<string | null>(null)
  const [applySuccessMessage, setApplySuccessMessage] = useState<string | null>(null)

  // Profile builder state
  const [profileName, setProfileName] = useState('')
  const [profileEmail, setProfileEmail] = useState('')
  const [profileSkills, setProfileSkills] = useState<string[]>([])
  const [profileSalary, setProfileSalary] = useState<[number, number]>([8, 20])
  const [profileWorkMode, setProfileWorkMode] = useState<'remote' | 'onsite' | 'hybrid'>('hybrid')
  const [profileLocation, setProfileLocation] = useState('')
  const [profileExperience, setProfileExperience] = useState('mid')

  // Filters state
  const [showFilters, setShowFilters] = useState(false)
  const [filterMinScore, setFilterMinScore] = useState(0)
  const [filterLocation, setFilterLocation] = useState('')
  const [filterSalaryMin, setFilterSalaryMin] = useState(0)

  // Always start fresh - user should input their details
  // No auto-fetch of existing jobseeker on mount

  const fetchMatches = async (jobseekerId: string) => {
    try {
      const res = await fetch(`/api/matches?jobseekerId=${jobseekerId}&includeDetails=true`)
      const data = await res.json()
      const list = Array.isArray(data) ? data : []
      setMatches(list)
      return list
    } catch (error) {
      console.error('Error fetching matches:', error)
      return []
    }
  }

  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  const buildFallbackMatchesFromJobs = (jobs: any[], skills: string[]) => {
    const normalizedSkills = skills.map(s => s.toLowerCase())

    const fallback = jobs.map((job, idx) => {
      const requiredSkills: string[] = job.requiredSkills || []
      const matchedSkills = requiredSkills.filter((skill: string) =>
        normalizedSkills.some(js => js.includes(skill.toLowerCase()) || skill.toLowerCase().includes(js))
      )

      const skillMatch = requiredSkills.length > 0
        ? Math.round((matchedSkills.length / requiredSkills.length) * 100)
        : 60

      const matchScore = Math.max(45, Math.min(92, Math.round(skillMatch * 0.6 + 30)))

      return {
        _id: `fallback-${job._id || idx}`,
        jobId: job._id,
        jobseekerId: jobseeker?._id,
        matchScore,
        skillMatch,
        experienceMatch: Math.max(40, matchScore - 8),
        locationMatch: 60,
        salaryMatch: 60,
        reasons: [
          'Live matching is still finalizing; showing a strong role candidate in the meantime.',
          ...(matchedSkills.length > 0 ? [`Skill overlap: ${matchedSkills.slice(0, 3).join(', ')}`] : []),
        ],
        status: 'pending',
        job,
      }
    })

    return fallback.sort((a, b) => b.matchScore - a.matchScore)
  }

  const fetchMatchesWithRetry = async (jobseekerId: string) => {
    const maxAttempts = 6
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const latest = await fetchMatches(jobseekerId)
      if (latest.length > 0) {
        setUsingFallbackMatches(false)
        return latest
      }
      await delay(1200)
    }

    // Final fallback: show active jobs as temporary recommendations, never an empty result screen.
    try {
      const jobsRes = await fetch('/api/jobs?status=active')
      const jobsData = await jobsRes.json()
      const jobs = Array.isArray(jobsData) ? jobsData : []
      if (jobs.length > 0) {
        const fallback = buildFallbackMatchesFromJobs(jobs, profileSkills)
        setMatches(fallback)
        setUsingFallbackMatches(true)
        return fallback
      }
    } catch (error) {
      console.error('Error building fallback matches:', error)
    }

    return []
  }

  const fetchScreenings = async (jobseekerId: string) => {
    try {
      const res = await fetch(`/api/screenings?jobseekerId=${jobseekerId}`)
      const data = await res.json()
      setScreenings(data)
    } catch (error) {
      console.error('Error fetching screenings:', error)
    }
  }

  // Handle AI-parsed resume from dropzone
  const handleResumeParsed = (insights: AIResumeInsights, file: File) => {
    setResumeInsights(insights)
    setResumeFile(file)
    setViewState('preview')
  }

  // Handle continue from preview → create jobseeker and go to profile builder
  const handlePreviewContinue = async () => {
    if (!resumeInsights || isProcessing) return
    setIsProcessing(true)
    try {
      const res = await fetch('/api/jobseekers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Resume is already parsed on the client, so we persist structured data directly.
          name: resumeInsights.name,
          email: resumeInsights.email,
          phone: resumeInsights.phone,
          location: resumeInsights.location,
          skills: resumeInsights.skills.map(s => s.name),
          experience: resumeInsights.experience.map(e => ({
            title: e.title,
            company: e.company,
            duration: e.duration,
            achievements: e.highlights,
          })),
          education: resumeInsights.education,
          availability: resumeInsights.availability,
        }),
      })

      if (!res.ok) {
        throw new Error(`Failed to create profile (${res.status})`)
      }

      const data = await res.json()
      setJobseeker(data)
      onJobseekerChange(data._id)
      
      // Populate profile builder from AI insights
      setProfileName(resumeInsights.name || data.name || '')
      setProfileEmail(resumeInsights.email || data.email || '')
      setProfileSkills(resumeInsights.skills.map(s => s.name) || data.skills || [])
      setProfileLocation(resumeInsights.location || data.location || '')
      if (resumeInsights.salaryEstimate) {
        setProfileSalary([resumeInsights.salaryEstimate.min, resumeInsights.salaryEstimate.max])
      }
      if (resumeInsights.locationPreference && ['remote', 'onsite', 'hybrid'].includes(resumeInsights.locationPreference)) {
        setProfileWorkMode(resumeInsights.locationPreference as 'remote' | 'onsite' | 'hybrid')
      }
      if (resumeInsights.seniorityLevel) {
        const levelMap: Record<string, string> = { intern: 'entry', junior: 'entry', mid: 'mid', senior: 'senior', lead: 'senior', principal: 'senior' }
        setProfileExperience(levelMap[resumeInsights.seniorityLevel] || 'mid')
      }
      
      setViewState('profile-builder')
      onRefresh()
    } catch (error) {
      console.error('Error creating profile:', error)
    }
    setIsProcessing(false)
  }

  // Handle find matches
  const handleFindMatches = async () => {
    if (!jobseeker) return
    
    setViewState('matching')
    setIsFetchingMatches(true)
    setUsingFallbackMatches(false)
    
    // Update jobseeker with profile data
    try {
      await fetch('/api/jobseekers', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: jobseeker._id,
          skills: profileSkills,
          salaryExpectation: { min: profileSalary[0], max: profileSalary[1] },
          location: profileLocation,
          availability: profileWorkMode,
        }),
      })

      // Ensure we have demo jobs to match against
      const seedCheck = await fetch('/api/seed')
      const seedStatus = await seedCheck.json()
      if (!seedStatus.hasData || seedStatus.counts?.jobs === 0) {
        // Seed demo jobs only (keeps current user)
        await fetch('/api/jobs/seed-demo', { method: 'POST' })
      }

      // Recalculate matches
      const matchRes = await fetch('/api/matches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobseekerId: jobseeker._id, recalculate: true }),
      })
      const matchData = await matchRes.json()
      
      // The POST returns { success, matches } - extract properly  
      if (matchData.matches && Array.isArray(matchData.matches)) {
        // matches from POST don't have populated job objects, so fetch enriched data
      }
      
      // Fetch enriched matches with retry to avoid empty intermediate states.
      await fetchMatchesWithRetry(jobseeker._id)
      onRefresh()
    } catch (error) {
      console.error('Error finding matches:', error)
      await fetchMatchesWithRetry(jobseeker._id)
    } finally {
      setIsFetchingMatches(false)
    }
  }

  const handleMatchingComplete = () => {
    setViewState('results')
  }

  // Filter matches
  const filteredMatches = useMemo(() => {
    return matches.filter(m => {
      if (m.matchScore < filterMinScore) return false
      if (filterLocation && m.job?.location !== filterLocation) return false
      if (filterSalaryMin && m.job?.salaryRange?.min < filterSalaryMin) return false
      return true
    }).sort((a, b) => b.matchScore - a.matchScore)
  }, [matches, filterMinScore, filterLocation, filterSalaryMin])

  const startScreening = (job?: any) => {
    setSelectedJob(job)
    setShowScreeningModal(true)
  }

  const handleApplyToJob = async (match: any) => {
    if (!jobseeker || !match?.jobId) return

    const applyId = String(match._id || match.jobId)
    setApplyingMatchId(applyId)

    try {
      // Require completed interview analysis before apply so employer always sees transcript + AI analysis.
      const screeningRes = await fetch(
        `/api/screenings?jobseekerId=${jobseeker._id}&jobId=${match.jobId}&status=completed`
      )
      const screeningData = await screeningRes.json()
      const completedScreenings = Array.isArray(screeningData) ? screeningData : []
      const latestCompleted = completedScreenings[0]

      if (!latestCompleted?.aiEvaluation || !latestCompleted?.transcript) {
        setSelectedJob(match.job)
        setShowScreeningModal(true)
        return
      }

      const payload: any = { status: 'applied' }

      // Fallback cards do not map to a persisted match id, so update by pair.
      if (String(match._id || '').startsWith('fallback-')) {
        payload.jobseekerId = jobseeker._id
        payload.jobId = match.jobId
      } else {
        payload.id = match._id
      }

      const transcriptSnippet = String(latestCompleted.transcript || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240)

      payload.employerNotes = [
        `AI readiness: ${latestCompleted.aiEvaluation.interviewReadiness || 'unknown'}`,
        `AI overall score: ${latestCompleted.scores?.overall ?? 'n/a'}`,
        `Assessment: ${latestCompleted.aiEvaluation.overallAssessment || 'n/a'}`,
        transcriptSnippet ? `Transcript snippet: ${transcriptSnippet}` : '',
      ].filter(Boolean).join(' | ')

      const res = await fetch('/api/matches', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        throw new Error(`Failed to apply (${res.status})`)
      }

      setSelectedMatch((prev: any) => prev ? { ...prev, status: 'applied' } : prev)
      setApplySuccessMessage('Applied successfully')
      setTimeout(() => setApplySuccessMessage(null), 2500)

      // Refresh list so employer side and analytics can pick up the new status.
      await fetchMatchesWithRetry(jobseeker._id)
      onRefresh()
    } catch (error) {
      console.error('Apply failed:', error)
    } finally {
      setApplyingMatchId(null)
    }
  }

  // ============ RENDER UPLOAD STATE ============
  if (viewState === 'upload') {
    return (
      <div className="max-w-xl mx-auto py-12 px-6">
        <div className="text-center mb-12">
          <div className="overline mb-4">Get Started</div>
          <h1 className="font-serif text-4xl md:text-5xl text-charcoal mb-4">
            Find Your <em className="text-gold">Perfect</em> Match
          </h1>
          <p className="text-warmgrey max-w-md mx-auto">
            Drop your resume and our AI will instantly analyze your skills, experience, and career trajectory.
          </p>
        </div>
        
        <ResumeDropzone onParsed={handleResumeParsed} isProcessing={isProcessing} />
      </div>
    )
  }

  // ============ RENDER RESUME PREVIEW ============
  if (viewState === 'preview' && resumeInsights && resumeFile) {
    return (
      <ResumePreview
        insights={resumeInsights}
        file={resumeFile}
        onContinue={handlePreviewContinue}
        isProcessing={isProcessing}
        onReupload={() => {
          setResumeInsights(null)
          setResumeFile(null)
          setViewState('upload')
        }}
      />
    )
  }

  // ============ RENDER PROFILE BUILDER ============
  if (viewState === 'profile-builder') {
    const canProceed = profileSkills.length >= 3 && profileLocation

    return (
      <div className="max-w-2xl mx-auto py-8 px-6 animate-fadeInUp">
        {/* Header */}
        <div className="mb-10">
          <div className="overline mb-3">Profile Builder</div>
          <h1 className="font-serif text-3xl md:text-4xl text-charcoal mb-2">
            Complete Your <em className="text-gold">Profile</em>
          </h1>
          <p className="text-warmgrey">Fine-tune your preferences to get the best matches.</p>
        </div>

        {/* Profile preview */}
        <div className="flex items-center gap-4 p-6 bg-taupe/30 mb-8">
          <div className="w-16 h-16 bg-charcoal flex items-center justify-center text-white font-serif text-2xl">
            {profileName ? profileName[0].toUpperCase() : <User className="w-8 h-8" />}
          </div>
          <div>
            <h3 className="font-serif text-xl text-charcoal">{profileName || 'Your Name'}</h3>
            <p className="text-warmgrey text-sm">{profileEmail || 'email@example.com'}</p>
          </div>
        </div>

        {/* Name & Email */}
        <div className="grid md:grid-cols-2 gap-6 mb-8">
          <div>
            <label className="overline mb-3 block">Full Name</label>
            <input
              type="text"
              value={profileName}
              onChange={(e) => setProfileName(e.target.value)}
              placeholder="John Doe"
              className="input-luxury"
            />
          </div>
          <div>
            <label className="overline mb-3 block">Email</label>
            <input
              type="email"
              value={profileEmail}
              onChange={(e) => setProfileEmail(e.target.value)}
              placeholder="john@example.com"
              className="input-luxury"
            />
          </div>
        </div>

        {/* Skills */}
        <div className="mb-8">
          <label className="overline mb-3 block">
            Your Skills <span className="text-gold">*</span>
          </label>
          <SkillAutocomplete 
            skills={profileSkills}
            onChange={setProfileSkills}
            placeholder="Type to add skills..."
          />
        </div>

        {/* Salary Range */}
        <SalaryRangeSlider
          value={profileSalary}
          onChange={setProfileSalary}
          min={0}
          max={100}
          label="Expected Salary (LPA)"
        />

        {/* Work Mode */}
        <WorkModeToggle
          value={profileWorkMode}
          onChange={setProfileWorkMode}
        />

        {/* Location */}
        <LocationSelector
          value={profileLocation}
          onChange={setProfileLocation}
        />

        {/* Experience */}
        <ExperienceSelector
          value={profileExperience}
          onChange={setProfileExperience}
        />

        {/* Validation message */}
        {!canProceed && (
          <div className="mb-6 p-4 bg-gold/10 border-l-4 border-gold text-sm text-charcoal">
            <strong>Almost there!</strong> Add at least 3 skills and select your location to continue.
          </div>
        )}

        {/* Submit */}
        <div className="flex items-center justify-between pt-6 border-t border-charcoal/10">
          <button
            onClick={() => {
              setResumeInsights(null)
              setResumeFile(null)
              setViewState('upload')
            }}
            className="text-warmgrey hover:text-charcoal transition-colors duration-300"
          >
            ← Upload Different Resume
          </button>
          <button
            onClick={handleFindMatches}
            disabled={!canProceed}
            className="btn-luxury disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <span className="flex items-center gap-2">
              <Search className="w-4 h-4" />
              Find My Matches
            </span>
          </button>
        </div>
      </div>
    )
  }

  // ============ RENDER MATCHING LOADER ============
  if (viewState === 'matching') {
    return (
      <MatchingLoader 
        isActive={true} 
        totalJobs={syncData?.stats?.totalJobs || 200}
        onComplete={handleMatchingComplete}
      />
    )
  }

  // ============ RENDER RESULTS ============
  return (
    <div className="flex h-full">
      {/* Left: Filters */}
      <div className={`${showFilters ? 'w-64' : 'w-0'} overflow-hidden transition-all duration-500 border-r border-charcoal/10`}>
        <div className="w-64 p-6">
          <div className="flex items-center justify-between mb-6">
            <h3 className="font-serif text-lg text-charcoal">Filters</h3>
            <button onClick={() => setShowFilters(false)} className="text-warmgrey hover:text-charcoal">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Min Score Filter */}
          <SingleSlider
            value={filterMinScore}
            onChange={setFilterMinScore}
            min={0}
            max={100}
            label="Minimum Score"
            formatValue={(v) => `${v}%`}
          />

          {/* Salary Filter */}
          <SingleSlider
            value={filterSalaryMin}
            onChange={setFilterSalaryMin}
            min={0}
            max={50}
            label="Min Salary (LPA)"
            formatValue={(v) => `₹${v}L`}
          />

          {/* Location Filter */}
          <div className="mt-6">
            <label className="text-sm text-warmgrey mb-2 block">Location</label>
            <select
              value={filterLocation}
              onChange={(e) => setFilterLocation(e.target.value)}
              className="w-full px-3 py-2 bg-transparent border border-charcoal/20 text-sm"
            >
              <option value="">All Locations</option>
              {Array.from(new Set(matches.map(m => m.job?.location).filter(Boolean))).map((loc: string) => (
                <option key={loc} value={loc}>{loc}</option>
              ))}
            </select>
          </div>

          {/* Clear Filters */}
          <button
            onClick={() => {
              setFilterMinScore(0)
              setFilterLocation('')
              setFilterSalaryMin(0)
            }}
            className="w-full mt-6 py-2 text-sm text-warmgrey hover:text-charcoal border border-charcoal/20 transition-colors duration-300"
          >
            Clear All Filters
          </button>
        </div>
      </div>

      {/* Center: Job Cards */}
      <div className="flex-1 overflow-y-auto">
        {applySuccessMessage && (
          <div className="mx-6 mt-4 p-3 border-l-4 border-score-excellent bg-score-excellent/10 text-score-excellent text-sm">
            {applySuccessMessage}
          </div>
        )}

        {/* Header */}
        <div className="sticky top-0 bg-alabaster z-10 p-6 border-b border-charcoal/10">
          <div className="flex items-center justify-between">
            <div>
              <div className="overline mb-1">
                {isFetchingMatches ? 'Finding your best matches...' : `${filteredMatches.length} Matches Found`}
              </div>
              <h2 className="font-serif text-2xl text-charcoal">
                Jobs for <em className="text-gold">{jobseeker?.name || 'You'}</em>
              </h2>
              {usingFallbackMatches && (
                <p className="text-xs text-warmgrey mt-1">
                  Showing curated roles while live matching completes in the background.
                </p>
              )}
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={() => setShowFilters(!showFilters)}
                className={`flex items-center gap-2 px-4 py-2 border transition-all duration-300
                  ${showFilters ? 'bg-charcoal text-white border-charcoal' : 'border-charcoal/20 text-charcoal hover:border-charcoal'}
                `}
              >
                <SlidersHorizontal className="w-4 h-4" />
                Filters
              </button>
              <button
                onClick={() => setViewState('profile-builder')}
                className="px-4 py-2 border border-charcoal/20 text-charcoal hover:border-charcoal transition-colors duration-300"
              >
                Edit Profile
              </button>
            </div>
          </div>
        </div>

        {/* Semantic matching callout */}
        {filteredMatches.length > 0 && (
          <div className="mx-6 mt-6 p-4 bg-gold/5 border-l-4 border-gold">
            <p className="text-sm text-charcoal">
              <strong>Semantic Matching:</strong> Jobs are ranked by understanding skill relationships, 
              not just keyword matches. "Backend Development" matches Python roles because our engine 
              understands the connection.
            </p>
          </div>
        )}

        {/* Screening History */}
        {screenings.length > 0 && (
          <div className="mx-6 mt-4">
            <h3 className="text-xs overline mb-3">Recent Screenings</h3>
            <div className="flex gap-3 overflow-x-auto pb-2">
              {screenings.slice(0, 5).map((scr: any) => {
                const score = scr.scores?.overall ?? 0
                const readiness = scr.aiEvaluation?.interviewReadiness
                return (
                  <div
                    key={scr._id}
                    className="flex-shrink-0 w-56 p-3 border border-charcoal/10 bg-white/50 rounded-lg"
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs text-warmgrey">
                        {new Date(scr.createdAt).toLocaleDateString()}
                      </span>
                      <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${
                        score >= 80 ? 'bg-score-excellent/10 text-score-excellent' :
                        score >= 60 ? 'bg-score-good/10 text-score-good' :
                        score >= 40 ? 'bg-score-fair/10 text-score-fair' :
                        'bg-score-poor/10 text-score-poor'
                      }`}>
                        {score}/100
                      </span>
                    </div>
                    <p className="text-sm text-charcoal font-medium truncate">
                      {scr.jobId ? 'Job Screening' : 'General Screening'}
                    </p>
                    {readiness && (
                      <p className="text-xs text-warmgrey mt-1 capitalize">
                        {readiness.replace('-', ' ')}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Job list */}
        <div className="p-6">
          {filteredMatches.length === 0 ? (
            <div className="text-center py-20">
              <div className="w-20 h-20 mx-auto mb-6 bg-taupe flex items-center justify-center">
                {isFetchingMatches ? (
                  <Search className="w-10 h-10 text-warmgrey animate-pulse" />
                ) : (
                  <Briefcase className="w-10 h-10 text-warmgrey" />
                )}
              </div>
              <h3 className="font-serif text-2xl text-charcoal mb-2">
                {isFetchingMatches ? 'Matching In Progress' : 'Refining Recommendations'}
              </h3>
              <p className="text-warmgrey mb-6">
                {isFetchingMatches
                  ? 'Your profile is being compared against available roles. This usually completes in a few seconds.'
                  : 'Recommendations are being refined. Try clearing filters or refresh suggestions.'}
              </p>
              <div className="flex items-center justify-center gap-3">
                <button
                  onClick={async () => {
                    if (!jobseeker || isFetchingMatches) return
                    setIsFetchingMatches(true)
                    await fetchMatchesWithRetry(jobseeker._id)
                    setIsFetchingMatches(false)
                  }}
                  className="btn-secondary"
                >
                  Refresh Suggestions
                </button>
                <button onClick={() => setViewState('profile-builder')} className="px-4 py-2 border border-charcoal/20 text-charcoal hover:border-charcoal transition-colors duration-300">
                  Edit Profile
                </button>
              </div>
            </div>
          ) : (
            <CascadeResults>
              {filteredMatches.map((match, index) => (
                <JobCard
                  key={match._id}
                  match={match}
                  jobseekerSkills={jobseeker?.skills || []}
                  isSelected={selectedMatch?._id === match._id}
                  onClick={() => setSelectedMatch(match)}
                  onPractice={() => startScreening(match.job)}
                  rank={index + 1}
                />
              ))}
            </CascadeResults>
          )}
        </div>
      </div>

      {/* Right: Detail Panel */}
      {selectedMatch && (
        <div className="w-96 border-l border-charcoal/10 overflow-y-auto">
          <JobDetailPanel
            match={selectedMatch}
            jobseekerSkills={jobseeker?.skills || []}
            onClose={() => setSelectedMatch(null)}
            onApply={() => handleApplyToJob(selectedMatch)}
            onPractice={() => startScreening(selectedMatch.job)}
            isApplying={applyingMatchId === String(selectedMatch?._id || selectedMatch?.jobId || '')}
            isApplied={selectedMatch?.status === 'applied'}
          />
        </div>
      )}

      {/* Screening Modal */}
      {showScreeningModal && (
        <ScreeningModal
          jobseeker={jobseeker}
          job={selectedJob}
          onClose={() => {
            setShowScreeningModal(false)
            if (jobseeker) fetchScreenings(jobseeker._id)
            onRefresh()
          }}
        />
      )}
    </div>
  )
}

// Job Card Component
function JobCard({ 
  match, 
  jobseekerSkills, 
  isSelected, 
  onClick, 
  onPractice,
  rank 
}: { 
  match: any
  jobseekerSkills: string[]
  isSelected: boolean
  onClick: () => void
  onPractice: () => void
  rank: number
}) {
  const job = match.job
  if (!job) return null

  const matchedSkills = job.requiredSkills?.filter((skill: string) =>
    jobseekerSkills.some(js => js.toLowerCase().includes(skill.toLowerCase()) ||
                              skill.toLowerCase().includes(js.toLowerCase()))
  ) || []

  const missingSkills = job.requiredSkills?.filter((skill: string) =>
    !jobseekerSkills.some(js => js.toLowerCase().includes(skill.toLowerCase()) ||
                               skill.toLowerCase().includes(js.toLowerCase()))
  ).slice(0, 2) || []

  return (
    <div 
      onClick={onClick}
      className={`border-t border-charcoal/10 py-6 cursor-pointer transition-all duration-500 group
        ${isSelected ? 'bg-taupe/30 border-l-4 border-l-gold pl-5' : 'hover:bg-taupe/20'}
      `}
    >
      <div className="flex items-start gap-4">
        {/* Score */}
        <ScoreBadge score={match.matchScore} size="lg" showLabel />

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between mb-2">
            <div>
              <h3 className="font-serif text-xl text-charcoal group-hover:text-gold transition-colors duration-300">
                {job.title}
              </h3>
              <p className="text-warmgrey">{job.company}</p>
            </div>
            <ArrowRight className="w-5 h-5 text-warmgrey group-hover:text-gold group-hover:translate-x-1 transition-all duration-300" />
          </div>

          {/* Meta */}
          <div className="flex flex-wrap gap-4 text-sm text-warmgrey mb-4">
            {job.location && (
              <span className="flex items-center gap-1">
                <MapPin className="w-3 h-3" />
                {job.location}
              </span>
            )}
            {job.salaryRange && (
              <span className="flex items-center gap-1">
                <Wallet className="w-3 h-3" />
                ₹{job.salaryRange.min}L - ₹{job.salaryRange.max}L
              </span>
            )}
          </div>

          {/* Skills */}
          <div className="flex flex-wrap gap-2">
            {matchedSkills.slice(0, 3).map((skill: string) => (
              <span key={skill} className="skill-pill">
                <Check className="w-3 h-3" />
                {skill}
              </span>
            ))}
            {missingSkills.map((skill: string) => (
              <span key={skill} className="skill-pill mismatch">
                {skill}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
