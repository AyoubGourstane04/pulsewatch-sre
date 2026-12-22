# Run Pulsewatch on Amazon EKS

Use this optional stack in a dedicated AWS sandbox. For a no-cloud rehearsal, use the [local procedure](../README.md). CloudFormation provisions the cluster only. Flux manages the workloads separately.

## Design and cost

Two private subnets in separate Availability Zones share one managed node group with two on-demand workers. Each subnet routes outbound image pulls and Git traffic through a NAT gateway in its own zone. A shared group does not guarantee one worker in each zone. The autoscaling group has bounds of two to four nodes. Automatic workload-based scaling requires a separate autoscaler.

The stack incurs charges even at idle. Budget for one [EKS control plane](https://aws.amazon.com/eks/pricing/), two T3-class medium EC2 instances, 60 GiB of gp3 storage, [two NAT gateways and two public IPv4 addresses](https://aws.amazon.com/vpc/pricing/), NAT processing, log ingestion, storage and data transfer. Estimate these in the [AWS calculator](https://calculator.aws/) for your region before creating the stack. The log group has 14-day retention and is deleted during teardown.

- The cluster uses [EKS 1.36 with standard support](https://docs.aws.amazon.com/eks/latest/userguide/kubernetes-versions.html). Schedule upgrades before standard support expires. EKS can automatically upgrade the control plane. Plan node and add-on updates separately.
- Nodes reach the private API endpoint. The public endpoint admits one operator IPv4 address. Only the supplied administrator role receives human cluster access through an EKS access entry. Use a dedicated short-lived session. Avoid distributing administrative credentials to CI.
- The managed VPC CNI enables [network policies](https://docs.aws.amazon.com/eks/latest/userguide/cni-network-policy-configure.html) after node bootstrap. CoreDNS and kube-proxy use EKS bootstrap defaults. The [node role](https://docs.aws.amazon.com/eks/latest/userguide/create-node-role.html) includes CNI permissions for bootstrap. IMDSv2 with hop limit one restricts pod access to node credentials. Move CNI permissions to a dedicated workload identity before sharing this cluster with untrusted tenants.

## Provision

Use Bash from the repository root, recent AWS CLI v2, kubectl compatible with Kubernetes 1.36 and a configured AWS profile. Verify the profile has permission to provision the stack resources, pass IAM roles and create service-linked roles if required. The administrator must have permission to describe the cluster. Select a region with at least two EKS-supported default Availability Zones, two spare Elastic IP allocations and sufficient EC2 quota. Check that 10.42.0.0/16 does not conflict with your network.

Supply the existing IAM role ARN behind your operator profile, **not** an STS session ARN. Enter your stable public egress IPv4 address including /32. The commands create a new stack only and fail if the name is already in use.

```bash
set -eu
export AWS_REGION=eu-west-1
stack=pulsewatch-lab
aws sts get-caller-identity
read -rp 'Administrator IAM role ARN > ' admin
read -rp 'Operator IPv4 CIDR ending in /32 > ' cidr
aws cloudformation validate-template --template-body file://infra/eks.json
aws cloudformation create-stack --stack-name "$stack" \
  --template-body file://infra/eks.json --capabilities CAPABILITY_IAM \
  --parameters "ParameterKey=AdminRoleArn,ParameterValue=$admin" \
               "ParameterKey=OperatorCidr,ParameterValue=$cidr" \
  --tags Key=Project,Value=Pulsewatch
aws cloudformation wait stack-create-complete --stack-name "$stack"
export KUBECONFIG="$(mktemp -d)/config"
aws eks update-kubeconfig --name "$stack" --alias "$stack"
kubectl get nodes -o wide
kubectl -n kube-system rollout status daemonset/aws-node --timeout=5m
aws eks describe-addon --cluster-name "$stack" --addon-name vpc-cni --query addon.status
```

Expect two Ready nodes and an ACTIVE add-on. Keep this shell open for the [GitOps deployment](../README.md). If provisioning fails or the waiter times out, inspect CloudFormation stack events before retrying. If your public IP changes, update OperatorCidr through CloudFormation with a reviewed change set.

## Remove the dedicated lab

Stop reconciliation and remove any Kubernetes resources that provision AWS load balancers or persistent volumes first. Verify the account, region, stack ID and project tag. Export any audit logs you need to retain. In the same Bash session run the following only when ready to destroy this lab.

```bash
aws sts get-caller-identity
aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].[StackId,Tags]'
read -rp 'Type the full stack ID above to delete this lab > ' id
if [[ -n "$id" && "$id" == "$(aws cloudformation describe-stacks --stack-name "$stack" --query 'Stacks[0].StackId' --output text)" ]]; then
  aws cloudformation delete-stack --stack-name "$id" &&
    aws cloudformation wait stack-delete-complete --stack-name "$id" &&
    unset KUBECONFIG
else
  echo 'Stack ID mismatch. Deletion cancelled.'
fi
```

Confirm DELETE_COMPLETE and check the region for leftover NAT gateways, Elastic IPs and volumes. If deletion fails, inspect stack events for externally created dependencies before retrying.
