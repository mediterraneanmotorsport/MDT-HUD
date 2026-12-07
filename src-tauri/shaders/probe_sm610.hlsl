// dxc: -T cs_6_10 -E main
// Toolchain/driver probe for Shader Model 6.10 (plan step 4): uses GetGroupWaveIndex(),
// new in SM 6.10, so a driver that accepts this PSO really runs 6.10 DXIL.
RWStructuredBuffer<uint> Out : register(u0);

[numthreads(64, 1, 1)]
void main(uint3 tid : SV_DispatchThreadID)
{
    Out[tid.x] = GetGroupWaveIndex() * 1000u + GetGroupWaveCount();
}
