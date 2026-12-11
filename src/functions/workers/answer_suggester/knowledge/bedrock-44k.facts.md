# Speaker facts: bedrock-44k

Hand-written by the speakers. The answer suggester reads this file together with the generated slide material
(bedrock-44k.md). Add confirmed facts and prepared answers here, one per line, then deploy the function.
Keep anything confidential out: suggestions are shown on the presenter screen, which may be visible to others.

## The talk

- Title: "44,000 Photos per Hour on Amazon Bedrock: How We Built, Scaled, and Secured It".
- AWS re:Invent 2026 community meetup, Wednesday December 2, 12:00 to 1:00 PM PT, Caesars Palace.
- Speakers: Luiz Machado, Tiago and Matheus.
- Blocks: opening and the problem (Luiz), the build (Luiz and Tiago), infrastructure and scale (Matheus),
  security (Luiz), then open discussion and closing with all three.

## The system

- Photos used in antifraud are read by a multimodal model on Amazon Bedrock, turned into embeddings, and compared
  in a vector database to find photos seen before or very similar ones.
- Volume: 44,000 photos per hour.

## Confirmed numbers and choices

- More than 250 million photos and vectors to compare against; about 1 million new vectors a day.
- Pipeline: S3, SQS, Lambda workers (about 400 concurrent executions on average), MD5 and pHash to catch exact copies and near-copies, a classifier that tags type and angle, then Amazon Bedrock.
- Reading model: Amazon Nova 2 Lite, called only for the 25 to 30% of photos with data (license plate, odometer, VIN, document); about 500 tokens per resized image; a fraction of a cent per extraction. It was the cheapest model that got 90% of test photos right within 1 second.
- Embeddings: almost every vehicle photo that passes MD5 and pHash is embedded; the embedding model hit its Bedrock quota first.
- Vector database: pgvector. Searches are filtered by photo type and angle (front only searches among fronts).
- Infrastructure as code: Serverless Framework. Region: us-east-2 (Ohio) with Bedrock cross-region inference. VPC with private endpoints for Bedrock and S3.
- Scaling: SQS in front, Lambda concurrency derived from the quota, retries with exponential backoff and jitter, a quota increase requested from AWS and cross-region inference.
- Metrics watched: age of the oldest photo in the queue, throttling rate, cost per thousand photos.
- Speakers: Luiz (Head of Engineering & IT, AWS Community Builder), Tiago (Head of Serverless), Matheus (DevOps Engineer, AWS Community Builder).

<!-- Add confirmed values here, for example: "- Embedding model: [name], [dimensions] dimensions." -->

## Prepared answers

<!-- Add questions you expect and the answer you want to give, for example:
- Q: Why not fine-tune a model? A: ...
-->
