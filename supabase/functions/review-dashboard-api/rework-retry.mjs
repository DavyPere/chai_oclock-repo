// A single retry for temporary capacity errors on the explicitly selected provider.
export async function retryReworkCapacity(complete, onRetry, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  try {
    return await complete();
  } catch (error) {
    if (!(error instanceof Error) || !/^model_request_failed_50[0234]$/.test(error.message)) throw error;
    await onRetry();
    await wait(3000);
    return complete();
  }
}
