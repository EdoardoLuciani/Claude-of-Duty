struct JetSrParams_std140_0
{
    @align(16) dims_0 : vec4<f32>,
    @align(16) phase_0 : vec4<f32>,
    @align(16) motion_0 : vec4<f32>,
    @align(16) options_0 : vec4<f32>,
};

@binding(0) @group(0) var<uniform> params_0 : JetSrParams_std140_0;
@binding(1) @group(0) var input_color_0 : texture_2d<f32>;

@binding(2) @group(0) var input_motion_0 : texture_2d<f32>;

@binding(3) @group(0) var prev_history_0 : texture_2d<f32>;

@binding(4) @group(0) var prev_gradients_0 : texture_2d<u32>;

@binding(5) @group(0) var point_sampler_0 : sampler;

@binding(12) @group(0) var residual_out_0 : texture_storage_2d<rgba16float, write>;

@binding(6) @group(0) var input_depth_0 : texture_2d<f32>;

@binding(7) @group(0) var residual_in_0 : texture_2d<f32>;

@binding(8) @group(0) var linear_sampler_0 : sampler;

@binding(9) @group(0) var output_color_0 : texture_storage_2d<rgba16float, write>;

@binding(10) @group(0) var next_history_0 : texture_storage_2d<rgba16float, write>;

@binding(11) @group(0) var next_gradients_0 : texture_storage_2d<r32uint, write>;

var<private> offsets_0 : array<vec2<i32>, i32(4)> = array<vec2<i32>, i32(4)>( vec2<i32>(i32(-1), i32(0)), vec2<i32>(i32(1), i32(0)), vec2<i32>(i32(0), i32(-1)), vec2<i32>(i32(0), i32(1)) );
fn sanitizeColor_0( rgb_0 : vec3<f32>) -> vec3<f32>
{
    return min(select(vec3<f32>(0.0f, 0.0f, 0.0f), rgb_0, (bitcast<vec3<u32>>((rgb_0))) < vec3<u32>(u32(2139095040), u32(2139095040), u32(2139095040))), vec3<f32>(65504.0f, 65504.0f, 65504.0f));
}

fn loadColor_0( source_0 : texture_2d<f32>,  idx_0 : vec2<i32>) -> vec3<f32>
{
    var _S1 : vec3<i32> = vec3<i32>(idx_0, i32(0));
    return sanitizeColor_0((textureLoad((source_0), ((_S1)).xy, ((_S1)).z)).xyz);
}

fn luma_0( c_0 : vec3<f32>) -> f32
{
    return dot(c_0, vec3<f32>(0.2125999927520752f, 0.71520000696182251f, 0.07220000028610229f));
}

fn hdrWeight_0( y_0 : f32) -> f32
{
    return smoothstep(4.0f, 12.0f, y_0);
}

fn prevUV_0( source_1 : texture_2d<f32>,  idx_1 : vec2<i32>,  uv_0 : vec2<f32>,  mvParams_0 : vec4<f32>) -> vec2<f32>
{
    var _S2 : vec3<i32> = vec3<i32>(idx_1, i32(0));
    var mv_0 : vec2<f32> = (textureLoad((source_1), ((_S2)).xy, ((_S2)).z).xy);
    var _S3 : vec2<u32> = vec2<u32>(u32(2139095040));
    var _S4 : vec2<f32>;
    if((all(((((bitcast<vec2<u32>>((mv_0))) & (_S3))) < _S3))))
    {
        _S4 = uv_0 + mv_0 * mvParams_0.xy + mvParams_0.zw;
    }
    else
    {
        _S4 = vec2<f32>(-1.0e+06f, -1.0e+06f);
    }
    return _S4;
}

fn reproject_0( source_2 : texture_2d<f32>,  idx_2 : vec2<i32>,  uv_1 : vec2<f32>,  mvParams_1 : vec4<f32>) -> vec2<f32>
{
    var prev_0 : vec2<f32> = prevUV_0(source_2, idx_2, uv_1, mvParams_1);
    var ok_0 : bool;
    if((all((prev_0 >= vec2<f32>(0.0f)))))
    {
        ok_0 = (all((prev_0 < vec2<f32>(1.0f))));
    }
    else
    {
        ok_0 = false;
    }
    var _S5 : vec2<f32>;
    if(ok_0)
    {
        _S5 = prev_0;
    }
    else
    {
        _S5 = vec2<f32>(-1.0f, -1.0f);
    }
    return _S5;
}

fn unpackHalf2x16_0( bits_0 : u32) -> vec2<f32>
{
    return vec2<f32>((unpack2x16float((bits_0)).x), (unpack2x16float(((bits_0 >> (u32(16))))).x));
}

struct JetSample_0
{
     rgb_1 : vec3<f32>,
     grad_0 : vec2<f32>,
};

fn resampleJet_0( source_3 : texture_2d<f32>,  gradients_0 : texture_2d<u32>,  pointSampler_0 : sampler,  prev_1 : vec2<f32>,  dstSize_0 : vec2<f32>,  invDst_0 : vec2<f32>,  needGrad_0 : bool) -> JetSample_0
{
    var p_0 : vec2<f32> = prev_1 * dstSize_0 - vec2<f32>(0.5f);
    var b_0 : vec2<f32> = floor(p_0);
    var f_0 : vec2<f32> = p_0 - b_0;
    var _S6 : vec2<f32> = vec2<f32>(1.0f);
    var gUV_0 : vec2<f32> = (b_0 + _S6) * invDst_0;
    var _S7 : vec4<f32> = (textureGather((i32(0)), (source_3), (pointSampler_0), (gUV_0)));
    var _S8 : vec4<f32> = (textureGather((i32(1)), (source_3), (pointSampler_0), (gUV_0)));
    var _S9 : vec4<f32> = (textureGather((i32(2)), (source_3), (pointSampler_0), (gUV_0)));
    var _S10 : vec4<u32> = (textureGather((i32(0)), (gradients_0), (pointSampler_0), (gUV_0)));
    var fm1_0 : vec2<f32> = f_0 - _S6;
    var fx1m_0 : f32 = - fm1_0.x;
    var fy1m_0 : f32 = - fm1_0.y;
    var _S11 : f32 = f_0.y;
    var _S12 : f32 = f_0.x;
    var wBil_0 : vec4<f32> = vec4<f32>(fx1m_0 * _S11, _S12 * _S11, _S12 * fy1m_0, fx1m_0 * fy1m_0);
    var rgbBil_0 : vec3<f32> = vec3<f32>(dot(_S7, wBil_0), dot(_S8, wBil_0), dot(_S9, wBil_0));
    var fG_0 : vec4<f32> = _S7 * vec4<f32>(0.2125999927520752f) + _S8 * vec4<f32>(0.71520000696182251f) + _S9 * vec4<f32>(0.07220000028610229f);
    var yBil_0 : f32 = dot(fG_0, wBil_0);
    var dy_0 : vec4<f32> = fG_0 - vec4<f32>(dot(fG_0, vec4<f32>(0.25f, 0.25f, 0.25f, 0.25f)));
    var varY_0 : f32 = dot(dy_0, dy_0);
    var covRGB_0 : vec3<f32> = vec3<f32>(dot(_S7, dy_0), dot(_S8, dy_0), dot(_S9, dy_0));
    var chromaSlope_0 : vec3<f32>;
    if(yBil_0 > 9.99999997475242708e-07f)
    {
        chromaSlope_0 = rgbBil_0 / vec3<f32>(yBil_0);
    }
    else
    {
        chromaSlope_0 = vec3<f32>(1.0f, 1.0f, 1.0f);
    }
    var lam_0 : f32 = 0.00100000004749745f * yBil_0 * yBil_0 + 0.00000999999974738f;
    var colorSlope_0 : vec3<f32> = (covRGB_0 + vec3<f32>(lam_0) * chromaSlope_0) / vec3<f32>((varY_0 + lam_0));
    var g00_0 : vec2<f32> = unpackHalf2x16_0(_S10.w);
    var g10_0 : vec2<f32> = unpackHalf2x16_0(_S10.z);
    var g01_0 : vec2<f32> = unpackHalf2x16_0(_S10.x);
    var g11_0 : vec2<f32> = unpackHalf2x16_0(_S10.y);
    var _S13 : f32 = g01_0.x;
    var _S14 : f32 = g00_0.x;
    var _S15 : f32 = g11_0.x;
    var _S16 : f32 = g10_0.x;
    var _S17 : f32 = g10_0.y;
    var _S18 : f32 = g00_0.y;
    var _S19 : f32 = _S17 - _S18;
    var _S20 : f32 = g11_0.y;
    var _S21 : f32 = g01_0.y;
    var fxy_0 : f32 = 0.25f * (_S13 - _S14 + _S15 - _S16 + (_S19 + _S20 - _S21));
    var f2_0 : vec2<f32> = f_0 * f_0;
    var _S22 : vec2<f32> = vec2<f32>(2.0f);
    var _S23 : vec2<f32> = _S22 * f_0;
    var _S24 : vec2<f32> = vec2<f32>(3.0f);
    var h01_0 : vec2<f32> = f2_0 * (_S24 - _S23);
    var h11_0 : vec2<f32> = f2_0 * fm1_0;
    var h10_0 : vec2<f32> = h11_0 - f_0 * fm1_0;
    var _S25 : f32 = h10_0.x;
    var _S26 : f32 = h11_0.x;
    var hxTwist_0 : f32 = (_S25 + _S26) * fxy_0;
    var _S27 : f32 = fG_0.w;
    var _S28 : f32 = fG_0.z;
    var _S29 : f32 = h01_0.x;
    var fx0_0 : f32 = mix(_S27, _S28, _S29) + _S25 * _S14 + _S26 * _S16;
    var _S30 : f32 = fG_0.x;
    var _S31 : f32 = fG_0.y;
    var fx1_0 : f32 = mix(_S30, _S31, _S29) + _S25 * _S13 + _S26 * _S15;
    var gy0_0 : f32 = mix(_S18, _S17, _S29) + hxTwist_0;
    var gy1_0 : f32 = mix(_S21, _S20, _S29) + hxTwist_0;
    var _S32 : f32 = h01_0.y;
    var _S33 : f32 = h10_0.y;
    var _S34 : f32 = h11_0.y;
    var _S35 : f32 = max(0.0f, mix(fx0_0, fx1_0, _S32) + _S33 * gy0_0 + _S34 * gy1_0);
    const _S36 : vec2<f32> = vec2<f32>(0.0f, 0.0f);
    var gradOut_0 : vec2<f32>;
    if(needGrad_0)
    {
        var dh01_0 : vec2<f32> = vec2<f32>(-6.0f) * f_0 * fm1_0;
        var dh11_0 : vec2<f32> = f_0 * (_S24 * f_0 - _S22);
        var dh10_0 : vec2<f32> = dh11_0 - _S23 + _S6;
        var _S37 : f32 = dh01_0.x;
        var dhxTwist_0 : f32 = (1.0f - _S37) * fxy_0;
        var _S38 : f32 = dh10_0.x;
        var _S39 : f32 = dh11_0.x;
        gradOut_0 = vec2<f32>(mix(_S37 * (_S28 - _S27) + _S38 * _S14 + _S39 * _S16, _S37 * (_S31 - _S30) + _S38 * _S13 + _S39 * _S15, _S32) + _S33 * (_S37 * _S19 + dhxTwist_0) + _S34 * (_S37 * (_S20 - _S21) + dhxTwist_0), dh01_0.y * (fx1_0 - fx0_0) + dh10_0.y * gy0_0 + dh11_0.y * gy1_0);
    }
    else
    {
        gradOut_0 = _S36;
    }
    var outSample_0 : JetSample_0;
    outSample_0.rgb_1 = max(vec3<f32>(0.0f, 0.0f, 0.0f), rgbBil_0 + colorSlope_0 * vec3<f32>((_S35 - yBil_0)));
    outSample_0.grad_0 = gradOut_0;
    return outSample_0;
}

fn maxc_0( v_0 : vec3<f32>) -> f32
{
    return max(v_0.x, max(v_0.y, v_0.z));
}

fn relErr_0( diff_0 : vec3<f32>,  base_0 : vec3<f32>,  eps_0 : f32) -> f32
{
    return maxc_0(diff_0 / (vec3<f32>(eps_0) + base_0));
}

fn forwardResidual_0( inPixel_0 : vec2<u32>,  source_4 : texture_2d<f32>,  motionSource_0 : texture_2d<f32>,  history_0 : texture_2d<f32>,  gradients_1 : texture_2d<u32>,  pointSampler_1 : sampler,  dims_1 : vec4<f32>,  phase_1 : vec4<f32>,  mvParams_2 : vec4<f32>,  options_1 : vec4<f32>) -> vec4<f32>
{
    var _S40 : vec2<i32> = vec2<i32>(inPixel_0);
    var c_1 : vec3<f32> = loadColor_0(source_4, _S40);
    var _S41 : bool;
    if((phase_1.w) == 0.0f)
    {
        _S41 = true;
    }
    else
    {
        _S41 = (hdrWeight_0(luma_0(c_1))) >= 1.0f;
    }
    if(_S41)
    {
        return vec4<f32>(0.0f, 0.0f, 0.0f, -1.0f);
    }
    var _S42 : vec2<f32> = dims_1.xy;
    var uvIn_0 : vec2<f32> = (vec2<f32>(_S40) + vec2<f32>(0.5f) + phase_1.xy) * (vec2<f32>(1.0f) / _S42);
    var mvIdx_0 : vec2<i32>;
    if((options_1.w) > 0.5f)
    {
        var _S43 : vec2<f32> = options_1.yz;
        mvIdx_0 = clamp(vec2<i32>(uvIn_0 * _S43), vec2<i32>(i32(0), i32(0)), vec2<i32>(_S43) - vec2<i32>(i32(1), i32(1)));
    }
    else
    {
        mvIdx_0 = _S40;
    }
    var prev_2 : vec2<f32> = reproject_0(motionSource_0, mvIdx_0, uvIn_0, mvParams_2);
    if((prev_2.x) < 0.0f)
    {
        return vec4<f32>(0.0f, 0.0f, 0.0f, -1.0f);
    }
    var last_0 : vec2<i32> = vec2<i32>(_S42) - vec2<i32>(i32(1), i32(1));
    const _S44 : vec2<i32> = vec2<i32>(i32(1), i32(0));
    const _S45 : vec2<i32> = vec2<i32>(i32(0), i32(0));
    var l_0 : vec3<f32> = loadColor_0(source_4, max(_S40 - _S44, _S45));
    var r_0 : vec3<f32> = loadColor_0(source_4, min(_S40 + _S44, last_0));
    const _S46 : vec2<i32> = vec2<i32>(i32(0), i32(1));
    var t_0 : vec3<f32> = loadColor_0(source_4, max(_S40 - _S46, _S45));
    var b_1 : vec3<f32> = loadColor_0(source_4, min(_S40 + _S46, last_0));
    var lo_0 : vec3<f32> = min(c_1, min(min(l_0, r_0), min(t_0, b_1)));
    var hi_0 : vec3<f32> = max(c_1, max(max(l_0, r_0), max(t_0, b_1)));
    var _S47 : JetSample_0 = resampleJet_0(history_0, gradients_1, pointSampler_1, prev_2, options_1.yz, dims_1.zw, false);
    const _S48 : vec3<f32> = vec3<f32>(65504.0f, 65504.0f, 65504.0f);
    var hIn_0 : vec3<f32> = min(_S47.rgb_1 * vec3<f32>(phase_1.z), _S48);
    var res_0 : vec3<f32> = c_1 - hIn_0;
    return vec4<f32>(clamp(res_0, vec3<f32>(-65504.0f, -65504.0f, -65504.0f), _S48), min(relErr_0(max(abs(res_0) - (vec3<f32>(0.0020000000949949f, 0.0020000000949949f, 0.0020000000949949f) + (hi_0 - lo_0) * vec3<f32>(0.07999999821186066f)), vec3<f32>(0.0f, 0.0f, 0.0f)), min(c_1, hIn_0), 0.01999999955296516f), 65504.0f));
}

@compute
@workgroup_size(8, 8, 1)
fn residual_main(@builtin(global_invocation_id) global_id_0 : vec3<u32>)
{
    var _S49 : bool;
    if((global_id_0.x) >= u32(params_0.dims_0.x))
    {
        _S49 = true;
    }
    else
    {
        _S49 = (global_id_0.y) >= u32(params_0.dims_0.y);
    }
    if(_S49)
    {
        return;
    }
    var _S50 : vec2<u32> = global_id_0.xy;
    var value_0 : vec4<f32> = forwardResidual_0(_S50, input_color_0, input_motion_0, prev_history_0, prev_gradients_0, point_sampler_0, params_0.dims_0, params_0.phase_0, params_0.motion_0, params_0.options_0);
    textureStore((residual_out_0), (_S50), (value_0));
    return;
}

fn rawToInvZ_0( depth_0 : f32,  depthInverted_0 : bool) -> f32
{
    var finite_0 : bool = (((bitcast<u32>((depth_0))) & (u32(2139095040)))) < u32(2139095040);
    var raw_0 : f32;
    if(depthInverted_0)
    {
        raw_0 = depth_0;
    }
    else
    {
        raw_0 = 1.0f - depth_0;
    }
    var _S51 : bool;
    if(finite_0)
    {
        _S51 = raw_0 > 1.00000001168609742e-07f;
    }
    else
    {
        _S51 = false;
    }
    if(_S51)
    {
    }
    else
    {
        raw_0 = 0.0f;
    }
    return raw_0;
}

fn guideInvZ_0( source_5 : texture_2d<f32>,  idx_3 : vec2<i32>,  depthInverted_1 : bool) -> f32
{
    var _S52 : vec3<i32> = vec3<i32>(idx_3, i32(0));
    return rawToInvZ_0((textureLoad((source_5), ((_S52)).xy, ((_S52)).z).x), depthInverted_1);
}

fn sameSurface_0( invZ_0 : f32,  prevInvZ_0 : f32) -> bool
{
    return (abs(invZ_0 - prevInvZ_0)) <= (0.05999999865889549f * max(invZ_0, prevInvZ_0));
}

fn mvIndexForRender_0( idx_4 : vec2<i32>,  mvDisplayRes_0 : bool,  phaseXY_0 : vec2<f32>,  invIn_0 : vec2<f32>,  dstSize_1 : vec2<f32>,  dstMax_0 : vec2<i32>) -> vec2<i32>
{
    if(!mvDisplayRes_0)
    {
        return idx_4;
    }
    return clamp(vec2<i32>((vec2<f32>(idx_4) + vec2<f32>(0.5f) + phaseXY_0) * invIn_0 * dstSize_1), vec2<i32>(i32(0), i32(0)), dstMax_0);
}

fn surfaceInvZFromBits_0( bits_1 : u32) -> f32
{
    var hi_1 : u32 = (bits_1 & (u32(65520)));
    if(hi_1 <= u32(1024))
    {
        return 0.0f;
    }
    return (unpack2x16float((hi_1)).x) * 0.0009765625f;
}

fn surfaceInvZ_0( a_0 : f32) -> f32
{
    return surfaceInvZFromBits_0((pack2x16float(vec2f((a_0),0.0))));
}

fn limitedSlope_0( left_0 : vec3<f32>,  right_0 : vec3<f32>) -> vec3<f32>
{
    const _S53 : vec3<f32> = vec3<f32>(0.0f, 0.0f, 0.0f);
    return clamp(left_0, min(right_0, _S53), max(right_0, _S53));
}

fn packSurface_0( invZ_1 : f32,  mass_0 : f32) -> f32
{
    var scaled_0 : f32;
    if(invZ_1 > 0.0f)
    {
        scaled_0 = clamp(invZ_1 * 1024.0f, 0.0001220703125f, 65504.0f);
    }
    else
    {
        scaled_0 = 0.00006103515625f;
    }
    return (unpack2x16float((((((pack2x16float(vec2f((scaled_0),0.0))) & (u32(65520)))) | (u32(clamp(round(mass_0), 1.0f, 15.0f)))))).x);
}

fn seed_0( source_6 : texture_2d<f32>,  linearSampler_0 : sampler,  p_1 : vec2<f32>,  renderSize_0 : vec2<f32>,  lo_1 : vec3<f32>,  hi_2 : vec3<f32>,  invZ_2 : f32) -> vec4<f32>
{
    var texW_0 : u32 = u32(0);
    var texH_0 : u32 = u32(0);
    {var dim = textureDimensions((source_6));((texW_0)) = dim.x;((texH_0)) = dim.y;};
    var _S54 : vec2<f32> = vec2<f32>(0.5f);
    return vec4<f32>(clamp(sanitizeColor_0((textureSampleLevel((source_6), (linearSampler_0), (clamp(p_1 + _S54, vec2<f32>(0.5f, 0.5f), renderSize_0 - _S54) * (vec2<f32>(1.0f) / vec2<f32>(f32(texW_0), f32(texH_0)))), (0.0f))).xyz), lo_1, hi_2), packSurface_0(invZ_2, 1.0f));
}

fn cubicCross_0( source_7 : texture_2d<f32>,  linearSampler_1 : sampler,  p_2 : vec2<f32>,  invSize_0 : vec2<f32>) -> vec3<f32>
{
    var base_1 : vec2<f32> = floor(p_2) + vec2<f32>(0.5f);
    var f_1 : vec2<f32> = fract(p_2);
    var _S55 : vec2<f32> = vec2<f32>(1.0f);
    var g_0 : vec2<f32> = _S55 - f_1;
    var _S56 : vec2<f32> = vec2<f32>(-0.64999997615814209f);
    var a_1 : vec2<f32> = _S56 * f_1 * g_0 * g_0;
    var d_0 : vec2<f32> = _S56 * g_0 * f_1 * f_1;
    var inner_0 : vec2<f32> = _S55 - a_1 - d_0;
    var mid_0 : vec2<f32> = (base_1 + (f_1 + a_1 - vec2<f32>(2.0f) * d_0) / inner_0) * invSize_0;
    var _S57 : f32 = base_1.x;
    var _S58 : f32 = invSize_0.x;
    var _S59 : f32 = mid_0.y;
    var _S60 : f32 = mid_0.x;
    var _S61 : f32 = base_1.y;
    var _S62 : f32 = invSize_0.y;
    return clamp((textureSampleLevel((source_7), (linearSampler_1), (mid_0), (0.0f))).xyz * vec3<f32>((inner_0.x + inner_0.y - 1.0f)) + ((textureSampleLevel((source_7), (linearSampler_1), (vec2<f32>((_S57 - 1.0f) * _S58, _S59)), (0.0f))).xyz * vec3<f32>(a_1.x) + (textureSampleLevel((source_7), (linearSampler_1), (vec2<f32>((_S57 + 2.0f) * _S58, _S59)), (0.0f))).xyz * vec3<f32>(d_0.x)) + ((textureSampleLevel((source_7), (linearSampler_1), (vec2<f32>(_S60, (_S61 - 1.0f) * _S62)), (0.0f))).xyz * vec3<f32>(a_1.y) + (textureSampleLevel((source_7), (linearSampler_1), (vec2<f32>(_S60, (_S61 + 2.0f) * _S62)), (0.0f))).xyz * vec3<f32>(d_0.y)), vec3<f32>(0.0f, 0.0f, 0.0f), vec3<f32>(65504.0f, 65504.0f, 65504.0f));
}

fn srWeight_0( s_0 : vec2<f32>) -> vec2<f32>
{
    var axis_0 : vec2<f32> = vec2<f32>(1.0f) - smoothstep(vec2<f32>(0.47999998927116394f, 0.47999998927116394f), vec2<f32>(0.60000002384185791f, 0.60000002384185791f), abs(s_0));
    var box_0 : f32 = axis_0.x * axis_0.y;
    return vec2<f32>(box_0, max(box_0, exp2(-4.32808494567871094f * dot(s_0, s_0))));
}

fn packHalf2x16_0( v_1 : vec2<f32>) -> u32
{
    return ((((pack2x16float(vec2f((v_1.x),0.0))) & (u32(65535)))) | ((((pack2x16float(vec2f((v_1.y),0.0))) << (u32(16))))));
}

fn historyRound_0( value_1 : vec3<f32>,  u_0 : f32) -> vec3<f32>
{
    var c_2 : vec3<f32> = clamp(value_1, vec3<f32>(0.0f, 0.0f, 0.0f), vec3<f32>(65504.0f, 65504.0f, 65504.0f));
    var ulp_0 : vec3<f32> = (bitcast<vec3<f32>>(((((bitcast<vec3<u32>>((max(c_2, vec3<f32>(0.00006103515625f, 0.00006103515625f, 0.00006103515625f))))) & (vec3<u32>(u32(2139095040), u32(2139095040), u32(2139095040))))) - vec3<u32>(u32(83886080), u32(83886080), u32(83886080)))));
    return floor(c_2 / ulp_0 + vec3<f32>(u_0)) * ulp_0;
}

fn temporalResolve_0( pixel_0 : vec2<u32>,  source_8 : texture_2d<f32>,  depthGuide_0 : texture_2d<f32>,  motionSource_1 : texture_2d<f32>,  residuals_0 : texture_2d<f32>,  history_1 : texture_2d<f32>,  pointSampler_2 : sampler,  linearSampler_2 : sampler,  gradients_2 : texture_2d<u32>,  dims_2 : vec4<f32>,  phase_2 : vec4<f32>,  mvParams_3 : vec4<f32>,  options_2 : vec4<f32>,  jet_0 : ptr<function, u32>) -> vec4<f32>
{
    (*jet_0) = u32(0);
    var depthInverted_2 : bool = (options_2.x) > 0.5f;
    var mvDisplayRes_1 : bool = (options_2.w) > 0.5f;
    var _S63 : vec2<f32> = dims_2.xy;
    var _S64 : vec2<f32> = vec2<f32>(1.0f);
    var _S65 : vec2<f32> = _S64 / _S63;
    var _S66 : vec2<f32> = vec2<f32>(0.5f);
    var _S67 : vec2<f32> = dims_2.zw;
    var uv_2 : vec2<f32> = (vec2<f32>(pixel_0) + _S66) * _S67;
    var scale_0 : vec2<f32> = _S63 * _S67;
    var invScale_0 : vec2<f32> = _S64 / scale_0;
    var _S68 : vec2<f32> = phase_2.xy;
    var p_3 : vec2<f32> = uv_2 * _S63 - _S66 - _S68;
    const _S69 : vec2<i32> = vec2<i32>(i32(1), i32(1));
    var last_1 : vec2<i32> = vec2<i32>(_S63) - _S69;
    var _S70 : vec2<i32> = vec2<i32>(floor(p_3));
    var f_2 : vec2<f32> = p_3 - vec2<f32>(_S70);
    var _S71 : i32 = _S70.x;
    var _S72 : i32 = last_1.x;
    var x0_0 : i32 = clamp(_S71, i32(0), _S72);
    var x1_0 : i32 = clamp(_S71 + i32(1), i32(0), _S72);
    var _S73 : i32 = _S70.y;
    var _S74 : i32 = last_1.y;
    var y0_0 : i32 = clamp(_S73, i32(0), _S74);
    var y1_0 : i32 = clamp(_S73 + i32(1), i32(0), _S74);
    var z00_0 : f32 = guideInvZ_0(depthGuide_0, vec2<i32>(x0_0, y0_0), depthInverted_2);
    var z10_0 : f32 = guideInvZ_0(depthGuide_0, vec2<i32>(x1_0, y0_0), depthInverted_2);
    var z01_0 : f32 = guideInvZ_0(depthGuide_0, vec2<i32>(x0_0, y1_0), depthInverted_2);
    var z11_0 : f32 = guideInvZ_0(depthGuide_0, vec2<i32>(x1_0, y1_0), depthInverted_2);
    var _S75 : array<f32, i32(4)> = array<f32, i32(4)>( z00_0, z10_0, z01_0, z11_0 );
    var edgeCell_0 : bool;
    if(!sameSurface_0(z00_0, z10_0))
    {
        edgeCell_0 = true;
    }
    else
    {
        edgeCell_0 = !sameSurface_0(z00_0, z01_0);
    }
    if(edgeCell_0)
    {
        edgeCell_0 = true;
    }
    else
    {
        edgeCell_0 = !sameSurface_0(z00_0, z11_0);
    }
    var _S76 : f32 = f_2.x;
    var rightHalf_0 : bool = _S76 >= 0.5f;
    var _S77 : f32 = f_2.y;
    var bottomHalf_0 : bool = _S77 >= 0.5f;
    var k_0 : i32;
    if(rightHalf_0)
    {
        k_0 = x1_0;
    }
    else
    {
        k_0 = x0_0;
    }
    var _S78 : i32;
    if(bottomHalf_0)
    {
        _S78 = y1_0;
    }
    else
    {
        _S78 = y0_0;
    }
    var at_0 : vec2<i32> = vec2<i32>(k_0, _S78);
    var z_0 : f32;
    if(bottomHalf_0)
    {
        if(rightHalf_0)
        {
            z_0 = z11_0;
        }
        else
        {
            z_0 = z01_0;
        }
    }
    else
    {
        if(rightHalf_0)
        {
            z_0 = z10_0;
        }
        else
        {
            z_0 = z00_0;
        }
    }
    var directHit_0 : bool = (all(((abs((p_3 - vec2<f32>(at_0)) * invScale_0)) <= _S66)));
    if(!edgeCell_0)
    {
        z_0 = mix(mix(z00_0, z10_0, _S76), mix(z01_0, z11_0, _S76), _S77);
    }
    var area_0 : f32 = scale_0.x * scale_0.y;
    var dstSize_2 : vec2<f32> = options_2.yz;
    var dstMax_1 : vec2<i32> = vec2<i32>(dstSize_2) - _S69;
    const _S79 : vec2<f32> = vec2<f32>(-1.0f, -1.0f);
    var guideHit_0 : bool;
    if(edgeCell_0)
    {
        guideHit_0 = !directHit_0;
    }
    else
    {
        guideHit_0 = false;
    }
    if(guideHit_0)
    {
        guideHit_0 = (phase_2.w) > 0.0f;
    }
    else
    {
        guideHit_0 = false;
    }
    var m_0 : bool;
    var _S80 : i32;
    var correspondence_0 : f32;
    var zOut_0 : f32;
    var wSum_0 : f32;
    var errSum_0 : f32;
    var locusErr_0 : f32;
    var prev_3 : vec2<f32>;
    var gPrev_0 : vec2<f32>;
    var at_1 : vec2<i32>;
    var mvAt_0 : vec2<i32>;
    if(guideHit_0)
    {
        prev_3 = _S79;
        correspondence_0 = 1.0e+10f;
        zOut_0 = -1.0f;
        at_1 = at_0;
        k_0 = i32(0);
        for(;;)
        {
            if(k_0 < i32(4))
            {
            }
            else
            {
                break;
            }
            var _S81 : i32 = k_0;
            if(((k_0 & (i32(1)))) == i32(1))
            {
                _S78 = x1_0;
            }
            else
            {
                _S78 = x0_0;
            }
            if(k_0 >= i32(2))
            {
                _S80 = y1_0;
            }
            else
            {
                _S80 = y0_0;
            }
            var ik_0 : vec2<i32> = vec2<i32>(_S78, _S80);
            var d_1 : vec2<f32> = vec2<f32>(ik_0) - p_3;
            var d2_0 : f32 = dot(d_1, d_1);
            if((prev_3.x) >= 0.0f)
            {
                guideHit_0 = sameSurface_0(_S75[_S81], z_0);
            }
            else
            {
                guideHit_0 = false;
            }
            if(guideHit_0)
            {
                m_0 = d2_0 < correspondence_0;
            }
            else
            {
                m_0 = (_S75[_S81]) > zOut_0;
            }
            if(!m_0)
            {
                k_0 = k_0 + i32(1);
                continue;
            }
            var prevK_0 : vec2<f32> = reproject_0(motionSource_1, mvIndexForRender_0(ik_0, mvDisplayRes_1, _S68, _S65, dstSize_2, dstMax_1), uv_2, mvParams_3);
            if((prevK_0.x) < 0.0f)
            {
                k_0 = k_0 + i32(1);
                continue;
            }
            var _S82 : vec3<i32> = vec3<i32>(clamp(vec2<i32>(prevK_0 * dstSize_2), vec2<i32>(i32(0), i32(0)), dstMax_1), i32(0));
            if(sameSurface_0(_S75[_S81], surfaceInvZ_0((textureLoad((history_1), ((_S82)).xy, ((_S82)).z)).w)))
            {
                gPrev_0 = prevK_0;
                wSum_0 = _S75[_S81];
                errSum_0 = d2_0;
                locusErr_0 = _S75[_S81];
                mvAt_0 = ik_0;
            }
            else
            {
                gPrev_0 = prev_3;
                wSum_0 = z_0;
                errSum_0 = correspondence_0;
                locusErr_0 = zOut_0;
                mvAt_0 = at_1;
            }
            prev_3 = gPrev_0;
            z_0 = wSum_0;
            correspondence_0 = errSum_0;
            zOut_0 = locusErr_0;
            at_1 = mvAt_0;
            k_0 = k_0 + i32(1);
        }
    }
    else
    {
        at_1 = at_0;
        prev_3 = _S79;
    }
    var delta_0 : vec2<f32> = p_3 - vec2<f32>(at_1);
    var c_3 : vec3<f32> = loadColor_0(source_8, at_1);
    const _S83 : vec2<i32> = vec2<i32>(i32(1), i32(0));
    const _S84 : vec2<i32> = vec2<i32>(i32(0), i32(0));
    var l_1 : vec3<f32> = loadColor_0(source_8, max(at_1 - _S83, _S84));
    var r_1 : vec3<f32> = loadColor_0(source_8, min(at_1 + _S83, last_1));
    const _S85 : vec2<i32> = vec2<i32>(i32(0), i32(1));
    var t_1 : vec3<f32> = loadColor_0(source_8, max(at_1 - _S85, _S84));
    var b_2 : vec3<f32> = loadColor_0(source_8, min(at_1 + _S85, last_1));
    var lo_2 : vec3<f32> = min(c_3, min(min(l_1, r_1), min(t_1, b_2)));
    var hi_3 : vec3<f32> = max(c_3, max(max(l_1, r_1), max(t_1, b_2)));
    var _S86 : f32 = delta_0.x;
    var _S87 : f32 = delta_0.y;
    var obs_0 : vec3<f32> = clamp(c_3 + limitedSlope_0(c_3 - l_1, r_1 - c_3) * vec3<f32>(_S86) + limitedSlope_0(c_3 - t_1, b_2 - c_3) * vec3<f32>(_S87), lo_2, hi_3);
    var loY_0 : f32 = luma_0(lo_2);
    var hiY_0 : f32 = luma_0(hi_3);
    if((prev_3.x) < 0.0f)
    {
        guideHit_0 = (phase_2.w) > 0.0f;
    }
    else
    {
        guideHit_0 = false;
    }
    if(guideHit_0)
    {
        if(mvDisplayRes_1)
        {
            mvAt_0 = vec2<i32>(pixel_0);
        }
        else
        {
            mvAt_0 = at_1;
        }
        prev_3 = reproject_0(motionSource_1, mvAt_0, uv_2, mvParams_3);
    }
    if((prev_3.x) < 0.0f)
    {
        return seed_0(source_8, linearSampler_2, p_3, _S63, lo_2, hi_3, z_0);
    }
    var hpos_0 : vec2<f32> = prev_3 * dstSize_2;
    var hIdx_0 : vec2<i32> = clamp(vec2<i32>(hpos_0), _S84, dstMax_1);
    var _S88 : vec3<i32> = vec3<i32>(hIdx_0, i32(0));
    var pt_0 : vec4<f32> = (textureLoad((history_1), ((_S88)).xy, ((_S88)).z));
    var pointBits_0 : u32 = (pack2x16float(vec2f((pt_0.w),0.0)));
    var prevZ_0 : f32 = surfaceInvZFromBits_0(pointBits_0);
    var travel_0 : f32 = length((prev_3 - uv_2) * dstSize_2);
    var still_0 : f32 = 1.0f - smoothstep(0.01999999955296516f, 1.5f, travel_0);
    if(!sameSurface_0(z_0, prevZ_0))
    {
        if(!directHit_0)
        {
            correspondence_0 = 0.0f;
            guideHit_0 = false;
            k_0 = i32(0);
            for(;;)
            {
                if(k_0 < i32(4))
                {
                }
                else
                {
                    break;
                }
                if(sameSurface_0(_S75[k_0], prevZ_0))
                {
                    if(((k_0 & (i32(1)))) == i32(1))
                    {
                        _S78 = x1_0;
                    }
                    else
                    {
                        _S78 = x0_0;
                    }
                    if(k_0 >= i32(2))
                    {
                        _S80 = y1_0;
                    }
                    else
                    {
                        _S80 = y0_0;
                    }
                    correspondence_0 = max(correspondence_0, 1.0f - smoothstep(0.0f, 1.5f, length((prevUV_0(motionSource_1, mvIndexForRender_0(vec2<i32>(_S78, _S80), mvDisplayRes_1, _S68, _S65, dstSize_2, dstMax_1), uv_2, mvParams_3) - prev_3) * dstSize_2)));
                    guideHit_0 = true;
                }
                k_0 = k_0 + i32(1);
            }
        }
        else
        {
            guideHit_0 = false;
            correspondence_0 = 0.0f;
        }
        if(!guideHit_0)
        {
            guideHit_0 = still_0 > 0.0f;
        }
        else
        {
            guideHit_0 = false;
        }
        if(guideHit_0)
        {
            var _S89 : i32 = i32(ceil(max(invScale_0.x, invScale_0.y)));
            k_0 = i32(0);
            var hit_0 : u32 = u32(0);
            for(;;)
            {
                if(k_0 < i32(4))
                {
                }
                else
                {
                    break;
                }
                var _S90 : i32 = k_0;
                var _S91 : vec3<i32> = vec3<i32>(clamp(hIdx_0 + offsets_0[k_0], _S84, dstMax_1), i32(0));
                var m_1 : bool = sameSurface_0(z_0, surfaceInvZ_0((textureLoad((history_1), ((_S91)).xy, ((_S91)).z)).w));
                if(_S89 > i32(1))
                {
                    var _S92 : vec3<i32> = vec3<i32>(clamp(hIdx_0 + offsets_0[_S90] * vec2<i32>(_S89), _S84, dstMax_1), i32(0));
                    var z2_0 : f32 = surfaceInvZ_0((textureLoad((history_1), ((_S92)).xy, ((_S92)).z)).w);
                    if(m_1)
                    {
                        guideHit_0 = true;
                    }
                    else
                    {
                        guideHit_0 = sameSurface_0(z_0, z2_0);
                    }
                    m_0 = guideHit_0;
                }
                else
                {
                    m_0 = m_1;
                }
                if(m_0)
                {
                    hit_0 = (hit_0 | (((u32(1) << (u32(k_0))))));
                }
                k_0 = k_0 + i32(1);
            }
            if(z_0 > prevZ_0)
            {
                guideHit_0 = hit_0 != u32(0);
            }
            else
            {
                if(((hit_0 & (u32(3)))) == u32(3))
                {
                    guideHit_0 = true;
                }
                else
                {
                    guideHit_0 = ((hit_0 & (u32(12)))) == u32(12);
                }
            }
            if(guideHit_0)
            {
                correspondence_0 = still_0;
            }
        }
        if(correspondence_0 <= 0.0f)
        {
            guideHit_0 = edgeCell_0;
        }
        else
        {
            guideHit_0 = false;
        }
        if(guideHit_0)
        {
            zOut_0 = 0.0f;
            k_0 = i32(0);
            for(;;)
            {
                if(k_0 < i32(4))
                {
                }
                else
                {
                    break;
                }
                if(((k_0 & (i32(1)))) == i32(1))
                {
                    _S78 = x1_0;
                }
                else
                {
                    _S78 = x0_0;
                }
                if(k_0 >= i32(2))
                {
                    _S80 = y1_0;
                }
                else
                {
                    _S80 = y0_0;
                }
                var _S93 : f32 = max(zOut_0, length((prevUV_0(motionSource_1, mvIndexForRender_0(vec2<i32>(_S78, _S80), mvDisplayRes_1, _S68, _S65, dstSize_2, dstMax_1), uv_2, mvParams_3) - prev_3) * dstSize_2));
                var _S94 : i32 = k_0 + i32(1);
                zOut_0 = _S93;
                k_0 = _S94;
            }
            correspondence_0 = 1.0f - smoothstep(0.25f, 1.0f, zOut_0);
        }
        if(correspondence_0 <= 0.0f)
        {
            return seed_0(source_8, linearSampler_2, p_3, _S63, lo_2, hi_3, z_0);
        }
        if(still_0 > 0.5f)
        {
            guideHit_0 = (max(abs(_S86), abs(_S87))) > 0.25f;
        }
        else
        {
            guideHit_0 = false;
        }
        if(guideHit_0)
        {
            zOut_0 = prevZ_0;
        }
        else
        {
            zOut_0 = z_0;
        }
    }
    else
    {
        correspondence_0 = 1.0f;
        zOut_0 = z_0;
    }
    var _S95 : vec3<f32> = pt_0.xyz;
    var _S96 : f32 = phase_2.z;
    var _S97 : vec3<f32> = vec3<f32>(_S96);
    const _S98 : vec3<f32> = vec3<f32>(65504.0f, 65504.0f, 65504.0f);
    var hdrGuard_0 : f32 = hdrWeight_0(max(hiY_0, luma_0(min(_S95 * _S97, _S98))));
    var jetW_0 : f32 = 1.0f - hdrGuard_0;
    const _S99 : vec2<f32> = vec2<f32>(0.0f, 0.0f);
    var h_0 : vec3<f32>;
    if(travel_0 <= 0.01499999966472387f)
    {
        var _S100 : vec2<f32> = unpackHalf2x16_0((textureLoad((gradients_2), ((_S88)).xy, ((_S88)).z).x));
        h_0 = _S95;
        gPrev_0 = _S100;
    }
    else
    {
        if(hdrGuard_0 < 1.0f)
        {
            var moved_0 : JetSample_0 = resampleJet_0(history_1, gradients_2, pointSampler_2, prev_3, dstSize_2, _S67, true);
            h_0 = moved_0.rgb_1;
            gPrev_0 = moved_0.grad_0;
        }
        else
        {
            h_0 = _S95;
            gPrev_0 = _S99;
        }
        if(hdrGuard_0 > 0.0f)
        {
            h_0 = mix(h_0, cubicCross_0(history_1, linearSampler_2, hpos_0 - _S66, _S67), vec3<f32>(hdrGuard_0));
        }
    }
    var h_1 : vec3<f32> = min(h_0 * _S97, _S98);
    var gLim_0 : f32 = max(hiY_0 - loY_0, 0.00499999988824129f) * 2.5f;
    var _S101 : f32 = - gLim_0;
    var _S102 : vec2<f32> = vec2<f32>(_S101, _S101);
    var _S103 : vec2<f32> = vec2<f32>(gLim_0, gLim_0);
    var gClamped_0 : vec2<f32> = clamp(gPrev_0 * vec2<f32>(_S96), _S102, _S103);
    var oldMass_0 : f32 = f32((pointBits_0 & (u32(15))));
    var _S104 : vec3<f32> = vec3<f32>(0.07999999821186066f);
    var pad_0 : vec3<f32> = (vec3<f32>(0.0020000000949949f) + min(c_3, hi_3 - lo_2) * _S104) * vec3<f32>((oldMass_0 / 15.0f));
    const _S105 : vec3<f32> = vec3<f32>(0.0f, 0.0f, 0.0f);
    var rect1x_0 : vec3<f32> = clamp(h_1, max(_S105, lo_2 - pad_0), hi_3 + pad_0);
    var agree1x_0 : f32 = 1.0f - saturate(relErr_0(abs(h_1 - rect1x_0), rect1x_0, 0.01999999955296516f));
    var wDisp_0 : vec2<f32> = srWeight_0((vec2<f32>(0) - delta_0) * invScale_0);
    var inBox_0 : f32 = wDisp_0.x;
    var wNearest_0 : f32 = wDisp_0.y;
    var a2_0 : f32 = area_0 * area_0;
    var _S106 : f32 = 1.0f - still_0;
    var aMove_0 : f32 = a2_0 * _S106;
    var _S107 : f32 = (1.0f - wNearest_0) * 0.60000002384185791f;
    var _S108 : bool = hdrGuard_0 < 1.0f;
    var histAgree_0 : f32;
    var gNum_0 : vec2<f32>;
    var gDen_0 : vec2<f32>;
    var resSum_0 : vec3<f32>;
    if(_S108)
    {
        k_0 = i32(0);
        resSum_0 = _S105;
        wSum_0 = 0.0f;
        errSum_0 = 0.0f;
        gNum_0 = _S99;
        gDen_0 = _S99;
        for(;;)
        {
            if(k_0 < i32(4))
            {
            }
            else
            {
                break;
            }
            if(edgeCell_0)
            {
                guideHit_0 = !sameSurface_0(z_0, _S75[k_0]);
            }
            else
            {
                guideHit_0 = false;
            }
            if(guideHit_0)
            {
                k_0 = k_0 + i32(1);
                continue;
            }
            var _S109 : bool = ((k_0 & (i32(1)))) == i32(1);
            if(_S109)
            {
                _S78 = x1_0;
            }
            else
            {
                _S78 = x0_0;
            }
            var _S110 : bool = k_0 >= i32(2);
            if(_S110)
            {
                _S80 = y1_0;
            }
            else
            {
                _S80 = y0_0;
            }
            var ik_1 : vec2<i32> = vec2<i32>(_S78, _S80);
            var _S111 : vec3<i32> = vec3<i32>(ik_1, i32(0));
            var rk_0 : vec4<f32> = (textureLoad((residuals_0), ((_S111)).xy, ((_S111)).z));
            var _S112 : f32 = rk_0.w;
            if(_S112 < 0.0f)
            {
                k_0 = k_0 + i32(1);
                continue;
            }
            var sk_0 : vec2<f32> = (vec2<f32>(ik_1) - p_3) * invScale_0;
            var wk_0 : vec2<f32> = srWeight_0(sk_0);
            var wkSr_0 : f32 = mix(wk_0.y, wk_0.x, aMove_0);
            if(_S109)
            {
                locusErr_0 = _S76;
            }
            else
            {
                locusErr_0 = 1.0f - _S76;
            }
            if(_S110)
            {
                histAgree_0 = _S77;
            }
            else
            {
                histAgree_0 = 1.0f - _S77;
            }
            var w_0 : f32 = wkSr_0 + _S107 * (locusErr_0 * histAgree_0);
            var _S113 : vec3<f32> = rk_0.xyz;
            var wSum_1 : f32 = wSum_0 + w_0;
            var errSum_1 : f32 = errSum_0 + _S112 * w_0;
            var gNum_1 : vec2<f32> = gNum_0 + vec2<f32>((wkSr_0 * luma_0(_S113))) * sk_0;
            var gDen_1 : vec2<f32> = gDen_0 + vec2<f32>(wkSr_0) * (sk_0 * sk_0);
            resSum_0 = resSum_0 + _S113 * vec3<f32>(w_0);
            wSum_0 = wSum_1;
            errSum_0 = errSum_1;
            gNum_0 = gNum_1;
            gDen_0 = gDen_1;
            k_0 = k_0 + i32(1);
        }
    }
    else
    {
        wSum_0 = 0.0f;
        resSum_0 = _S105;
        errSum_0 = 0.0f;
        gDen_0 = _S99;
        gNum_0 = _S99;
    }
    var hasRes_0 : bool = wSum_0 > 0.00009999999747379f;
    var _S114 : f32 = min(wSum_0, 1.0f);
    var resMove_0 : vec3<f32>;
    if(hasRes_0)
    {
        resMove_0 = resSum_0 / vec3<f32>(wSum_0);
    }
    else
    {
        resMove_0 = _S105;
    }
    if(hasRes_0)
    {
        locusErr_0 = errSum_0 / wSum_0;
    }
    else
    {
        locusErr_0 = 1.0f;
    }
    var locusAgree_0 : f32 = (1.0f - smoothstep(0.20000000298023224f, 0.5f, locusErr_0)) * (1.0f - _S106 * smoothstep(2.0f, 4.0f, luma_0(h_1) / max(hiY_0, 0.00999999977648258f))) * (1.0f - a2_0 * aMove_0) * jetW_0;
    var _S115 : f32 = max(agree1x_0, locusAgree_0);
    if(still_0 > 0.0f)
    {
        guideHit_0 = _S108;
    }
    else
    {
        guideHit_0 = false;
    }
    if(guideHit_0)
    {
        guideHit_0 = agree1x_0 < 0.99000000953674316f;
    }
    else
    {
        guideHit_0 = false;
    }
    if(guideHit_0)
    {
        var _S116 : i32 = i32(round(0.75f * max(invScale_0.x, invScale_0.y)));
        var hMin_0 : vec3<f32> = _S95;
        var hMax_0 : vec3<f32> = _S95;
        k_0 = i32(0);
        for(;;)
        {
            if(k_0 < i32(4))
            {
            }
            else
            {
                break;
            }
            var _S117 : i32 = k_0;
            var _S118 : vec3<i32> = vec3<i32>(clamp(hIdx_0 + offsets_0[k_0], _S84, dstMax_1), i32(0));
            var n1_0 : vec3<f32> = (textureLoad((history_1), ((_S118)).xy, ((_S118)).z)).xyz;
            var hMin_1 : vec3<f32> = min(hMin_0, n1_0);
            var hMax_1 : vec3<f32> = max(hMax_0, n1_0);
            if(_S116 > i32(1))
            {
                var _S119 : vec3<i32> = vec3<i32>(clamp(hIdx_0 + offsets_0[_S117] * vec2<i32>(_S116), _S84, dstMax_1), i32(0));
                var n2_0 : vec3<f32> = (textureLoad((history_1), ((_S119)).xy, ((_S119)).z)).xyz;
                var _S120 : vec3<f32> = max(hMax_1, n2_0);
                hMin_0 = min(hMin_1, n2_0);
                hMax_0 = _S120;
            }
            else
            {
                hMin_0 = hMin_1;
                hMax_0 = hMax_1;
            }
            k_0 = k_0 + i32(1);
        }
        var hMin_2 : vec3<f32> = min(hMin_0 * _S97, _S98);
        var hMax_2 : vec3<f32> = min(hMax_0 * _S97, _S98);
        var hDiff_0 : vec3<f32> = hMax_2 - hMin_2;
        var hasEdge_0 : f32 = smoothstep(0.34999999403953552f, 0.85000002384185791f, maxc_0(hDiff_0) / max(maxc_0(abs(c_3 - h_1)), 0.00009999999747379f));
        var hPad_0 : vec3<f32> = vec3<f32>(0.0020000000949949f, 0.0020000000949949f, 0.0020000000949949f) + hDiff_0 * _S104;
        var cRect_0 : vec3<f32> = clamp(c_3, max(_S105, hMin_2 - hPad_0), hMax_2 + hPad_0);
        var _S121 : vec3<f32> = min(c_3, cRect_0);
        if(edgeCell_0)
        {
            h_0 = hDiff_0 * vec3<f32>(0.5f);
        }
        else
        {
            h_0 = _S105;
        }
        histAgree_0 = (1.0f - saturate(relErr_0(abs(c_3 - cRect_0), _S121 + h_0, 0.00499999988824129f))) * hasEdge_0;
    }
    else
    {
        histAgree_0 = 0.0f;
    }
    var stillTrust_0 : f32 = still_0 * jetW_0 * histAgree_0;
    var confidence_0 : f32 = min(oldMass_0, mix(4.0f, 15.0f, still_0)) * mix(_S115, 1.0f, 0.75f * stillTrust_0) * correspondence_0;
    var retained_0 : f32 = confidence_0 / (1.0f + 0.34999999403953552f * _S106 * confidence_0) * (1.0f + area_0 * still_0 * smoothstep(8.0f, 15.0f, confidence_0));
    var wBp_0 : f32 = mix(_S114, inBox_0, still_0);
    var massHit_0 : f32 = mix(wNearest_0, inBox_0, still_0);
    var _S122 : f32 = max(massHit_0, (1.0f - agree1x_0) * (1.0f - stillTrust_0));
    var trust_0 : f32;
    if(hasRes_0)
    {
        trust_0 = _S115 * jetW_0;
    }
    else
    {
        trust_0 = 0.0f;
    }
    var hBase_0 : vec3<f32> = mix(rect1x_0, h_1, vec3<f32>(max(locusAgree_0, stillTrust_0)));
    var wObs_0 : f32 = mix(_S122, wBp_0, trust_0);
    var result_0 : vec3<f32> = max(_S105, hBase_0 + mix(mix(obs_0 - hBase_0, resMove_0 + (h_1 - hBase_0), vec3<f32>(trust_0)), c_3 - hBase_0, vec3<f32>((still_0 * inBox_0))) * vec3<f32>((wObs_0 / max(retained_0 + wObs_0, 0.00009999999747379f))));
    var _S123 : vec2<f32> = vec2<f32>(6.0f);
    (*jet_0) = packHalf2x16_0(clamp((gClamped_0 + _S123 / (vec2<f32>(max(retained_0 * mix(1.0f, 0.5f, still_0), 2.0f)) + _S123 * gDen_0) * gNum_0) * vec2<f32>(trust_0), _S102, _S103));
    var u_1 : f32 = fract(f32(((((pixel_0.x * u32(73)) ^ ((pixel_0.y * u32(151))))) & (u32(255)))) / 256.0f + phase_2.y + 0.5f);
    var _S124 : vec3<f32> = historyRound_0(result_0, u_1);
    if(u_1 < massHit_0)
    {
        z_0 = 1.0f;
    }
    else
    {
        z_0 = 0.0f;
    }
    return vec4<f32>(_S124, packSurface_0(zOut_0, confidence_0 + z_0));
}

@compute
@workgroup_size(8, 8, 1)
fn resolve_main(@builtin(global_invocation_id) global_id_1 : vec3<u32>)
{
    var _S125 : bool;
    if((global_id_1.x) >= u32(params_0.options_0.y))
    {
        _S125 = true;
    }
    else
    {
        _S125 = (global_id_1.y) >= u32(params_0.options_0.z);
    }
    if(_S125)
    {
        return;
    }
    var jet_1 : u32 = u32(0);
    var _S126 : vec2<u32> = global_id_1.xy;
    var value_2 : vec4<f32> = temporalResolve_0(_S126, input_color_0, input_depth_0, input_motion_0, residual_in_0, prev_history_0, point_sampler_0, linear_sampler_0, prev_gradients_0, params_0.dims_0, params_0.phase_0, params_0.motion_0, params_0.options_0, &(jet_1));
    textureStore((output_color_0), (_S126), (vec4<f32>(value_2.xyz, 1.0f)));
    textureStore((next_history_0), (_S126), (value_2));
    textureStore((next_gradients_0), (_S126), vec4<u32>((jet_1), 0, 0, 1));
    return;
}

