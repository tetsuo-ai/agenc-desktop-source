/** Classify runtime stop evidence before falling back to provider diagnostics. */
export function goalFailureReason(message: string): string | null {
  if (/unpriced_(?:provider_response|under_hard_cap|model_under_hard_cap|service_tier_under_hard_cap)/i.test(message))
    return "Core could not price this model. Update Core and try again";
  if (/verification_failed|verification (?:failed|did not pass)/i.test(message))
    return "its check did not pass";
  if (/deadline_expired|deadline exceeded/i.test(message)) return "it reached its time limit";
  if (/insufficient[_ ](?:balance|credits?|funds|quota)|no credits|(?:run )?out of credits|credit balance|balance is too low|exceeded your current quota|payment required|\b(?:HTTP )?402\b|LLMFundsError|(?:credits?|billing quota) exhausted|refuses the request for the account's plan or quota/i.test(message))
    return "the provider says the account has no credits left";
  if (/budget_exceeded/i.test(message)) return "it reached its budget limit";
  if (/token limit/i.test(message)) return "it reached its token limit";
  if (/budget_exhausted|(?:cost|spending) limit/i.test(message))
    return "it reached its spending limit";
  if (/rate[_ -]?limit|too many requests|RESOURCE_EXHAUSTED per-minute|\b(?:HTTP )?429\b/i.test(message))
    return "the provider is limiting requests. Try again later";
  if (/policy_denied|approval_denied/i.test(message)) return "a permission rule blocked one of its steps";
  if (/approval_required/i.test(message)) return "one of its steps needs approval";
  if (/review_rejected/i.test(message)) return "the review did not approve the change";
  if (/LLMTimeoutError|provider.*timed out/i.test(message)) return "the provider took too long to respond. Try again later";
  if (/execution admission|admission[_ ](?:denied|deny)|unbounded_|provider_budget_contract_unavailable|token_accounting_unavailable|context_window_exceeded|allocation_blocked|provider_overrun/i.test(message))
    return "Core could not admit the next step within the run's limits";
  return null;
}

export function isGoalProviderConnectionFailure(message: string): boolean {
  return /LLMAuthenticationError|LLMMissingCredentialsError|invalid_api_key|(?:missing|invalid|no|expired|incorrect) (?:api.?key|credentials?)|unauthorized|authentication failed|not signed in|\bHTTP 401\b|ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed|connection (?:closed|failed|lost)|network (?:error|unreachable)/i.test(message);
}
