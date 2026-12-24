/**
 * RTV-128: `deploy/shop/backup-storage.yaml`, the store the shop's backups are copied to. Nothing here talks to AWS;
 * this pins what a wrong edit would silently lose: old copies outlive a stolen server key, and nobody else can read them.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as yaml from "js-yaml";

const file = resolve(__dirname, "..", "..", "..", "..", "deploy", "shop", "backup-storage.yaml");
const tag = (name: string) => new yaml.Type(`!${name}`, { kind: "scalar", construct: (v: string) => `${name}:${v}` });
type Statement = { Effect: string; Action: string[]; Resource: string | string[]; Condition?: unknown };
type Resource = { Type: string; DeletionPolicy?: string; UpdateReplacePolicy?: string; Properties: Record<string, unknown> };
const template = yaml.load(readFileSync(file, "utf8"), { schema: yaml.DEFAULT_SCHEMA.extend(["Ref", "GetAtt", "Sub"].map(tag)) }) as {
  Resources: Record<string, Resource>; Outputs: Record<string, { Value: string }>;
};
const all = (type: string) => Object.values(template.Resources).filter((r) => r.Type === type);

describe("the backup store", () => {
  it("makes one bucket and one key holder per server, and nothing else", () => {
    expect(Object.values(template.Resources).map((r) => r.Type).sort()).toEqual([
      "AWS::IAM::User", "AWS::IAM::User", "AWS::S3::Bucket", "AWS::S3::Bucket", "AWS::S3::BucketPolicy", "AWS::S3::BucketPolicy",
    ]);
  });

  it("keeps every bucket private, encrypted and versioned for 90 days, also when the stack is deleted", () => {
    for (const bucket of all("AWS::S3::Bucket")) {
      expect(bucket).toMatchObject({
        DeletionPolicy: "Retain",
        UpdateReplacePolicy: "Retain",
        Properties: {
          VersioningConfiguration: { Status: "Enabled" },
          PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
          BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }] },
          LifecycleConfiguration: { Rules: [{ Status: "Enabled", NoncurrentVersionExpiration: { NoncurrentDays: 90 } }] },
        },
      });
    }
  });

  it.each([["PostgresKeyHolder", "PostgresBackups"], ["ErpnextKeyHolder", "ErpnextBackups"]])(
    "%s may use only %s, and cannot remove an old version or change a setting",
    (user, bucket) => {
      const policies = template.Resources[user]?.Properties["Policies"] as { PolicyDocument: { Statement: Statement[] } }[];
      expect(policies.flatMap((p) => p.PolicyDocument.Statement)).toEqual([
        { Effect: "Allow", Action: ["s3:ListBucket", "s3:GetBucketLocation"], Resource: `GetAtt:${bucket}.Arn` },
        { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"], Resource: `Sub:\${${bucket}.Arn}/*` },
      ]);
      expect(Object.keys(template.Resources[user]?.Properties ?? {}).sort()).toEqual(["Path", "Policies"]);
    },
  );

  it("makes no key: a key made here would be readable in the stack's outputs", () => {
    expect(all("AWS::IAM::AccessKey")).toEqual([]);
    expect(Object.values(template.Outputs).map((o) => o.Value).sort()).toEqual([
      "Ref:ErpnextBackups", "Ref:ErpnextKeyHolder", "Ref:PostgresBackups", "Ref:PostgresKeyHolder",
    ]);
  });
});
