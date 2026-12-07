function Sync-PleyeTodo {
	<#
	.SYNOPSIS
	Keeps a local TODO.md in sync with pleye's "tests to do" checklist for a branch.

	.DESCRIPTION
	If TODO.md doesn't exist yet, this pulls the run's *unchecked* (i.e. failed) tests
	into it. If it already exists, the file is POSTed back to pleye, which re-syncs each
	test's checkbox to the current run and slots in any tests that started failing since —
	while preserving the file's order, links and any manual notes.

	Runs best on PowerShell 7+ (correct UTF-8 handling for the "›" in test titles).

	.PARAMETER BaseUrl
	The pleye instance to sync against. The copy served by a pleye instance
	defaults to that instance; a standalone copy defaults to the production
	deployment.

	.EXAMPLE
	Sync-PleyeTodo -Branch main

	.EXAMPLE
	# Point it at a preview deployment and a specific commit
	Sync-PleyeTodo -BaseUrl 'https://pleye-preview-73-example.ai.meso.umontpellier.fr' `
	    -Branch feature/x -Commit 1a2b3c4
	#>
	[CmdletBinding()]
	param(
		[string] $BaseUrl  = 'https://pleye-biodimedia-data-terra.ai.meso.umontpellier.fr',

		# Owner and Repo default to the current repository's GitHub name, via gh
		[string] $Owner    = '',
		[string] $Repo     = '',
		# Defaults to the branch currently checked out in this directory
		[string] $Branch   = '',
		[string] $Commit   = 'latest',
		[string] $TodoPath = 'TODO.md',

		# Optional extra request headers, e.g. @{ Authorization = 'Bearer …' }
		[hashtable] $Headers = @{}
	)

	if (-not $Owner -or -not $Repo) {
		try {
			$nameWithOwner = gh repo view --json nameWithOwner --jq .nameWithOwner 2>$null | Select-Object -First 1
		} catch {
			$nameWithOwner = ''
		}
		if (-not $nameWithOwner -or $nameWithOwner -notmatch '/') {
			throw 'Could not determine the current repository (gh not found, or not in a GitHub repository?) - pass -Owner and -Repo explicitly.'
		}
		$nameWithOwner = $nameWithOwner -split '/', 2
		if (-not $Owner) { $Owner = $nameWithOwner[0] }
		if (-not $Repo) { $Repo = $nameWithOwner[1] }
	}

	if (-not $Branch) {
		$Branch = git branch --show-current 2>$null | Select-Object -First 1
		if (-not $Branch) {
			throw 'Could not determine the current branch (not a git repository, or detached HEAD?) - pass -Branch explicitly.'
		}
	}

	# Absolute path, so it works regardless of the .NET current directory
	$todoFull = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($TodoPath)
	$url = '{0}/{1}/{2}/branches/{3}/checklist.md' -f $BaseUrl.TrimEnd('/'), $Owner, $Repo, $Branch
	$utf8 = [System.Text.UTF8Encoding]::new($false) # UTF-8 without BOM

	$method = 'Get'
	if (-not (Test-Path -LiteralPath $todoFull)) {
		Write-Host 'TODO.md not found - pulling the unchecked checklist into it...'
		$requestUri = "$($url)?commit=$($Commit)&unchecked"
	}
	else {
		Write-Host 'TODO.md exists - re-syncing its checkboxes (and slotting in new failures)...'
		$existing   = [System.IO.File]::ReadAllText($todoFull, $utf8)
		$bytes      = $utf8.GetBytes($existing)
		$requestUri = "$($url)?commit=$($Commit)"
		$method     = 'Post'
	}

	$request = @{
		Uri             = $requestUri
		Headers         = $Headers
		UseBasicParsing = $true
	}
	if ($method -eq 'Post') {
		$request.Method      = 'Post'
		$request.Body        = $bytes
		$request.ContentType = 'text/markdown; charset=utf-8'
	}

	try {
		$body = (Invoke-WebRequest @request).Content
	} catch {
		# Invoke-WebRequest throws on non-2xx responses; the response text (pleye's
		# error message) is in ErrorDetails - surface it instead of writing a broken
		# TODO.md.
		$responseText = $_.ErrorDetails.Message
		if (-not $responseText) { $responseText = $_.Exception.Message }
		throw "pleye responded with an error instead of the checklist:`n$responseText"
	}

	[System.IO.File]::WriteAllText($todoFull, $body, $utf8)
	Write-Host "Done: $todoFull"
}