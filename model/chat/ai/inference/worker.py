"""Run Lumis Studio's chat message sequence against an embedded CPU model."""
import argparse
import json
import sys

from llama_cpp import Llama

CONTEXT = 4096


def send(event, **payload):
    print(json.dumps({"event": event, **payload}, ensure_ascii=False), flush=True)


def fit_messages(model, messages, budget):
    messages = list(messages)

    def size():
        return sum(16 + len(model.tokenize(row["content"].encode(), add_bos=False))
                   for row in messages)

    while len(messages) > 2 and size() > budget:
        del messages[1:min(3, len(messages)-1)]
    while size() > budget:
        target = max(range(len(messages)), key=lambda i: len(messages[i]["content"]))
        row = messages[target]
        row["content"] = row["content"][:int(len(row["content"]) * 0.75)]
    return messages


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--threads", type=int, choices=(1, 2), default=1)
    args = parser.parse_args()
    model = Llama(
        model_path=args.model, n_ctx=CONTEXT, n_batch=128, n_threads=args.threads,
        n_threads_batch=args.threads, use_mmap=True, n_gpu_layers=0, chat_format="chatml", verbose=False,
    )
    send("ready")
    for line in sys.stdin:
        try:
            job = json.loads(line)
            limit = max(1, min(320, int(job.get("maxTokens", 256))))
            prompt = fit_messages(model, job["messages"], CONTEXT-limit-128)
            output = model.create_chat_completion(
                messages=prompt, max_tokens=limit, temperature=0.25,
                top_p=0.9, repeat_penalty=1.1, stream=True,
            )
            for piece in output:
                choices = piece.get("choices", [])
                delta = choices[0].get("delta", {}).get("content") if choices else None
                if delta:
                    send("delta", text=delta)
            send("done")
        except Exception as exc:
            print(type(exc).__name__, file=sys.stderr, flush=True)
            send("error")


if __name__ == "__main__":
    main()
