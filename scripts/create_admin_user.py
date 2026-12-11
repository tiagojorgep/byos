#!/usr/bin/env python3
"""Create (or reset the password of) a presenter account in the Cognito user pool.

The user pool only allows admin-created users, so this is the only way to add a
presenter. The password is read from the ADMIN_PASSWORD environment variable or
prompted interactively. It is never accepted as a command line argument.

Idempotent: running it again for the same email only resets the password.

Usage:
  AWS_PROFILE=<your-profile> python scripts/create_admin_user.py presenter@example.com [--stage dev]
"""

import argparse
import getpass
import logging
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Any

import boto3
from botocore.exceptions import BotoCoreError, ClientError

RED = "\033[0;31m"
YELLOW = "\033[0;33m"
GREEN = "\033[0;32m"
RESET = "\033[0m"

REGION = "us-east-2"
LOG_DIR = Path(__file__).resolve().parent.parent / "logs"


def setup_logging() -> Path:
  """Write plain-text logs to logs/ with a timestamped file name."""
  LOG_DIR.mkdir(exist_ok=True)
  log_file = LOG_DIR / f"create_admin_user_{datetime.now():%Y%m%d_%H%M%S}.log"
  logging.basicConfig(filename=log_file, level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
  return log_file


def critical(message: str) -> None:
  logging.error(message)
  print(f"{RED}ERROR: {message}{RESET}", file=sys.stderr)


def warn(message: str) -> None:
  logging.warning(message)
  print(f"{YELLOW}WARNING: {message}{RESET}")


def ok(message: str) -> None:
  logging.info(message)
  print(f"{GREEN}{message}{RESET}")


def read_password() -> str:
  password = os.environ.get("ADMIN_PASSWORD") or getpass.getpass("Password: ")
  if not os.environ.get("ADMIN_PASSWORD") and password != getpass.getpass("Repeat password: "):
    raise ValueError("Passwords do not match.")
  return password


def user_exists(client: Any, pool_id: str, email: str) -> bool:
  try:
    client.admin_get_user(UserPoolId=pool_id, Username=email)
  except ClientError as error:
    if error.response["Error"]["Code"] == "UserNotFoundException":
      return False
    raise
  return True


def main() -> int:
  parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  parser.add_argument("email")
  parser.add_argument("--stage", default="dev")
  args = parser.parse_args()

  log_file = setup_logging()
  session = boto3.Session(region_name=REGION)
  if session.get_credentials() is None:
    critical("No AWS credentials found. Set AWS_PROFILE or sign in first.")
    return 1

  try:
    password = read_password()
    pool_id = session.client("ssm").get_parameter(Name=f"/remote-presentation/{args.stage}/user-pool-id")["Parameter"]["Value"]
    cognito = session.client("cognito-idp")

    if user_exists(cognito, pool_id, args.email):
      warn(f"User {args.email} already exists. Only the password will be reset.")
    else:
      cognito.admin_create_user(
        UserPoolId=pool_id,
        Username=args.email,
        MessageAction="SUPPRESS",
        UserAttributes=[{"Name": "email", "Value": args.email}, {"Name": "email_verified", "Value": "true"}],
      )
    # A permanent password avoids the NEW_PASSWORD_REQUIRED challenge on first login
    cognito.admin_set_user_password(UserPoolId=pool_id, Username=args.email, Password=password, Permanent=True)
  except ValueError as error:
    critical(str(error))
    return 1
  except ClientError as error:
    code = error.response["Error"]["Code"]
    critical(f"AWS request failed ({code}). Details in {log_file}")
    logging.exception("AWS request failed")
    return 1
  except BotoCoreError:
    critical(f"Could not reach AWS. Details in {log_file}")
    logging.exception("AWS connection failed")
    return 1

  ok(f"Presenter ready: {args.email} (stage {args.stage}). Log: {log_file}")
  return 0


if __name__ == "__main__":
  sys.exit(main())
