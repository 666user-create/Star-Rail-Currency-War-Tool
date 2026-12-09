param(
  [Parameter(Mandatory = $true)][string]$ImagePath,
  [string]$LanguageTag = 'zh-Hans-CN'
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$stage = 'engine'
$totalClock = [Diagnostics.Stopwatch]::StartNew()

function Write-Result($value) {
  [Console]::Out.WriteLine(($value | ConvertTo-Json -Compress -Depth 10))
}

function Line-Box($line) {
  $words = @($line.words)
  if ($words.Count -eq 0) { return $null }
  $left = ($words | ForEach-Object { $_.x } | Measure-Object -Minimum).Minimum
  $top = ($words | ForEach-Object { $_.y } | Measure-Object -Minimum).Minimum
  $right = ($words | ForEach-Object { $_.x + $_.width } | Measure-Object -Maximum).Maximum
  $bottom = ($words | ForEach-Object { $_.y + $_.height } | Measure-Object -Maximum).Maximum
  return @{ text = ($line.text -replace '\s', ''); x = $left; y = $top; width = $right - $left; height = $bottom - $top }
}

function Result-Lines($result, [double]$originX = 0, [double]$originY = 0, [double]$factor = 1) {
  return @($result.Lines | ForEach-Object {
    @{ text = $_.Text; words = @($_.Words | ForEach-Object {
      @{ text = $_.Text; x = $originX + $_.BoundingRect.X/$factor; y = $originY + $_.BoundingRect.Y/$factor;
         width = $_.BoundingRect.Width/$factor; height = $_.BoundingRect.Height/$factor }
    }) }
  })
}

function Page-AnchorScore([string]$text) {
  $label=$text -replace '\s',''; $score=0
  foreach($pattern in @('我的[阵陣陈]容|MyLineup','[标標][准準]博弈|超[频頻]博弈|StandardGambit|Overclock.*Gambit',
    '[对對]局[胜勝]利|[对對]局失[败敗利]|[触觸][发發][晋晉]升[赛賽]|TriggerAscensionMatch|^Victory$|^Defeat$',
    '下一[页頁]|上一[页頁]|返回[货貨][币幣][战戰][争爭]|NextPage|PreviousPage|ReturntoCurrencyWars',
    '投[资資][环環]境|投[资資]策略|[羁羈][绊絆](信息|[资資][讯訊])|本局奇遇|主角光[环環]|[Il]nvestment|Bond[Il]nformation',
    '小[队隊]生命[值直位]?|SquadHP')){
    if($label -match $pattern){$score++}
  }
  return $score
}

function Merge-MissingAnchorLines($primaryLines, $otherLines) {
  $merged = @($primaryLines)
  $primaryText = (($primaryLines | ForEach-Object { $_.text }) -join "`n") -replace '\s',''
  $categories = @(
    '我的[阵陣陈]容|MyLineup',
    '[标標][准準]博弈|超[频頻]博弈|StandardGambit|Overclock.*Gambit',
    '[对對]局[胜勝]利|[对對]局失[败敗利]|[触觸][发發][晋晉]升[赛賽]|TriggerAscensionMatch|^Victory$|^Defeat$',
    '下一[页頁]|上一[页頁]|返回[货貨][币幣][战戰][争爭]|NextPage|PreviousPage|ReturntoCurrencyWars',
    '投[资資][环環]境|投[资資]策略|主角光[环環]|[Il]nvestmentEnvironment|[Il]nvestmentStrategy',
    '[羁羈][绊絆](信息|[资資][讯訊])|Bond[Il]nformation',
    '小[队隊]生命[值直位]?|SquadHP'
  )
  foreach($pattern in $categories) {
    if ($primaryText -match $pattern) { continue }
    $cand = $otherLines | Where-Object { ($_.text -replace '\s','') -match $pattern } | Select-Object -First 1
    if ($cand) {
      $merged += $cand
      $primaryText += ($cand.text -replace '\s','')
    }
  }
  return $merged
}

function Install-ImageTools {
  Add-Type -AssemblyName System.Drawing
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
public sealed class RatingContextImage {
  public Bitmap Image;
  public Rectangle Bounds;
  public int GlyphStartX;
}
public static class CurrencyOcrImageTools {
  public static Bitmap FromBgra(byte[] pixels, int width, int height) {
    Bitmap bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
    BitmapData data = bitmap.LockBits(new Rectangle(0,0,width,height),ImageLockMode.WriteOnly,PixelFormat.Format32bppArgb);
    try { for(int y=0;y<height;y++) Marshal.Copy(pixels,y*width*4,IntPtr.Add(data.Scan0,y*data.Stride),width*4); }
    finally { bitmap.UnlockBits(data); }
    return bitmap;
  }
  public static byte[] Png(Bitmap bitmap) {
    using(MemoryStream stream=new MemoryStream()) { bitmap.Save(stream,ImageFormat.Png);return stream.ToArray(); }
  }
  public static Bitmap CropMaxRgb(Bitmap source, Rectangle bounds, double factor, int threshold) {
    using(Bitmap small = new Bitmap(bounds.Width,bounds.Height,PixelFormat.Format32bppArgb)) {
      using(Graphics g=Graphics.FromImage(small)) g.DrawImage(source,new Rectangle(0,0,bounds.Width,bounds.Height),bounds,GraphicsUnit.Pixel);
      if(threshold>=0) {
        BitmapData bd = small.LockBits(new Rectangle(0,0,small.Width,small.Height),ImageLockMode.ReadWrite,PixelFormat.Format32bppArgb);
        try {
          int stride = Math.Abs(bd.Stride);
          byte[] buf = new byte[stride * small.Height];
          Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
          for(int y=0;y<small.Height;y++) {
            int row = y * stride;
            for(int x=0;x<small.Width;x++) {
              int idx = row + x*4;
              int v = Math.Max(buf[idx+2], Math.Max(buf[idx+1], buf[idx]));
              byte bw = v >= threshold ? (byte)0 : (byte)255;
              buf[idx]=bw; buf[idx+1]=bw; buf[idx+2]=bw; buf[idx+3]=255;
            }
          }
          Marshal.Copy(buf, 0, bd.Scan0, buf.Length);
        } finally { small.UnlockBits(bd); }
      }
      int sw = Math.Max(8, (int)Math.Round(bounds.Width*factor));
      int sh = Math.Max(8, (int)Math.Round(bounds.Height*factor));
      Bitmap scaled=new Bitmap(sw,sh,PixelFormat.Format32bppArgb);
      using(Graphics g=Graphics.FromImage(scaled)) {g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.DrawImage(small,new Rectangle(0,0,scaled.Width,scaled.Height));}
      return scaled;
    }
  }
  public static Bitmap CropNeutral(Bitmap source, Rectangle bounds, double factor, int minChannel, int maxChroma) {
    using(Bitmap small = new Bitmap(bounds.Width,bounds.Height,PixelFormat.Format32bppArgb)) {
      using(Graphics g=Graphics.FromImage(small)) g.DrawImage(source,new Rectangle(0,0,bounds.Width,bounds.Height),bounds,GraphicsUnit.Pixel);
      BitmapData bd = small.LockBits(new Rectangle(0,0,small.Width,small.Height),ImageLockMode.ReadWrite,PixelFormat.Format32bppArgb);
      try {
        int stride = Math.Abs(bd.Stride);
        byte[] buf = new byte[stride * small.Height];
        Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
        for(int y=0;y<small.Height;y++) {
          int row = y * stride;
          for(int x=0;x<small.Width;x++) {
            int idx = row + x*4;
            int b = buf[idx], gr = buf[idx+1], r = buf[idx+2];
            int lo = Math.Min(r, Math.Min(gr, b));
            int hi = Math.Max(r, Math.Max(gr, b));
            // 仅保留中性亮白/亮灰文字（小队生命值 + 数字），剔除高饱和黄色心形图标
            byte bw = (lo >= minChannel && (hi - lo) <= maxChroma) ? (byte)0 : (byte)255;
            buf[idx]=bw; buf[idx+1]=bw; buf[idx+2]=bw; buf[idx+3]=255;
          }
        }
        Marshal.Copy(buf, 0, bd.Scan0, buf.Length);
      } finally { small.UnlockBits(bd); }
      int sw = Math.Max(8, (int)Math.Round(bounds.Width*factor));
      int sh = Math.Max(8, (int)Math.Round(bounds.Height*factor));
      Bitmap scaled=new Bitmap(sw,sh,PixelFormat.Format32bppArgb);
      using(Graphics g=Graphics.FromImage(scaled)) {g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.DrawImage(small,new Rectangle(0,0,scaled.Width,scaled.Height));}
      return scaled;
    }
  }
  public static RatingContextImage RatingGlyphContext(Bitmap source, Rectangle bounds, int threshold) {
    int w=bounds.Width, h=bounds.Height;
    bool[] mask=new bool[w*h], seen=new bool[w*h];
    int[] queue=new int[w*h];
    List<int[]> parts=new List<int[]>();
    BitmapData bd = source.LockBits(bounds, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    try {
      int stride = Math.Abs(bd.Stride);
      byte[] buf = new byte[stride * h];
      Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
      for(int y=0;y<h;y++) {
        int row = y * stride;
        for(int x=0;x<w;x++) {
          int idx = row + x*4;
          int v = Math.Max(buf[idx+2], Math.Max(buf[idx+1], buf[idx]));
          mask[y*w+x] = v >= threshold;
        }
      }
    } finally { source.UnlockBits(bd); }

    int edgeX = Math.Max(2, (int)(w * 0.03)), edgeY = Math.Max(2, (int)(h * 0.03));
    for(int index=0;index<mask.Length;index++){
      if(!mask[index]||seen[index])continue;
      int head=0,tail=0; queue[tail++]=index; seen[index]=true;
      int left=w,top=h,right=0,bottom=0;
      while(head<tail){
        int item=queue[head++], x=item%w, y=item/w;
        left=Math.Min(left,x); top=Math.Min(top,y); right=Math.Max(right,x); bottom=Math.Max(bottom,y);
        for(int dy=-1;dy<=1;dy++)for(int dx=-1;dx<=1;dx++){
          int nx=x+dx,ny=y+dy; if(nx<0||nx>=w||ny<0||ny>=h)continue;
          int next=ny*w+nx; if(mask[next]&&!seen[next]){seen[next]=true;queue[tail++]=next;}
        }
      }
      int cw=right-left+1, ch=bottom-top+1;
      if(tail < Math.Max(24, (int)(w*h*0.004)) || ch < Math.Max(12, (int)(h*0.16))) continue;
      // 排除贴近外框或覆盖整块菱形边框的大连通域
      if((left<=edgeX || top<=edgeY || right>=w-1-edgeX || bottom>=h-1-edgeY) && (ch > h*0.68 || cw > w*0.68)) continue;
      if(ch > h*0.68 && cw/(double)ch >= 0.8 && tail/(double)(cw*ch) < 0.22) continue;
      parts.Add(new[]{tail,left,top,right,bottom,cw,ch});
    }
    if(parts.Count==0) return null;
    parts.Sort((a,b)=>b[0].CompareTo(a[0]));
    int[] primary = parts[0];
    double pcy = (primary[2]+primary[4])/2.0;
    int bx=primary[1], by=primary[2], br=primary[3], bb=primary[4];
    int totalArea = primary[0];
    // 合并同行等高的多个 S（支持 SS / SSS）
    for(int i=1;i<parts.Count;i++){
      int[] p = parts[i];
      double cy = (p[2]+p[4])/2.0;
      if(Math.Abs(p[6]-primary[6]) <= primary[6]*0.28 && Math.Abs(cy-pcy) <= primary[6]*0.25 && p[5]/(double)p[6] <= 1.0) {
        bx=Math.Min(bx,p[1]); by=Math.Min(by,p[2]); br=Math.Max(br,p[3]); bb=Math.Max(bb,p[4]);
        totalArea += p[0];
      }
    }
    int gw=br-bx+1, gh=bb-by+1;
    if(gw<=0||gh<10||gw/(double)gh>3.2||gw/(double)gh<0.25) return null;
    double fill = totalArea/(double)(gw*gh);
    if(fill<0.12||fill>0.85) return null;
    int targetHeight = 48;
    int targetWidth = Math.Max(12, (int)Math.Round(gw * (double)targetHeight / gh));
    int glyphStartX = 134;
    Bitmap image = new Bitmap(glyphStartX + targetWidth + 24, 96, PixelFormat.Format32bppArgb);
    using(Bitmap glyph = new Bitmap(gw, gh, PixelFormat.Format32bppArgb)){
      for(int y=0;y<gh;y++)for(int x=0;x<gw;x++)glyph.SetPixel(x,y,mask[(y+by)*w+x+bx]?Color.Black:Color.White);
      using(Graphics g=Graphics.FromImage(image)){
        g.Clear(Color.White);
        g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        using(Font font=new Font("Arial",38,FontStyle.Regular,GraphicsUnit.Pixel)) g.DrawString("Grade",font,Brushes.Black,10,23);
        g.InterpolationMode=InterpolationMode.HighQualityBicubic;
        g.DrawImage(glyph,new Rectangle(glyphStartX,21,targetWidth,targetHeight));
      }
    }
    return new RatingContextImage{Image=image,Bounds=new Rectangle(bounds.X+bx,bounds.Y+by,gw,gh),GlyphStartX=glyphStartX};
  }
}
'@
}

function Recognize-Drawing($image, $recognizer) {
  $bytes = [CurrencyOcrImageTools]::Png($image)
  $memory = New-Object IO.MemoryStream(,$bytes)
  $random = $null
  try {
    $random = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
    $imageDecoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($random)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $software = Await-Result ($imageDecoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try { return Await-Result ($recognizer.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult]) }
    finally { $software.Dispose() }
  } finally { if ($random) {$random.Dispose()}; $memory.Dispose() }
}

function Safe-Rectangle([double]$x, [double]$y, [double]$right, [double]$bottom, [int]$width, [int]$height) {
  $left = [int][Math]::Max(0,[Math]::Floor($x)); $top = [int][Math]::Max(0,[Math]::Floor($y))
  $endX = [int][Math]::Min($width,[Math]::Ceiling($right)); $endY = [int][Math]::Min($height,[Math]::Ceiling($bottom))
  if ($endX-$left -lt 8 -or $endY-$top -lt 8) { return $null }
  return New-Object Drawing.Rectangle($left,$top,($endX-$left),($endY-$top))
}

function Read-ExtraRegions($source, [int]$width, [int]$height, $lines, $recognizer) {
  $boxes = @($lines | ForEach-Object { Line-Box $_ } | Where-Object { $_ })
  if ($width * $height -gt 20000000) { return @() }
  $lineup = $boxes | Where-Object { $_.text -match '我的[阵陈]容|MyLineup' } | Select-Object -First 1
  $bondHeading = $boxes | Where-Object { $_.text -match '[羁羈][绊絆](信息|[资資][讯訊])|Bond[Il]nformation' } | Select-Object -First 1
  $investment = $boxes | Where-Object { $_.text -match '投[资資][环環]境|投[资資]策略|主角光[环環]|[Il]nvestment' } | Select-Object -First 1
  $title = $boxes | Where-Object { $_.text -match '[对對]局[胜勝]利|[对對]局失[败敗利]|[触觸][发發][晋晉]升[赛賽]|TriggerAscensionMatch|^Victory$|^Defeat$' } | Select-Object -First 1
  $mode = $boxes | Where-Object { $_.text -match '[标標][准準]博弈|超[频頻]博弈|StandardGambit|Overclock.*Gambit' } | Select-Object -First 1
  if (-not $lineup -and -not $bondHeading -and -not $investment -and -not $title -and -not $mode) { return @() }

  $lineupX = if ($lineup) { $lineup.x } elseif ($bondHeading) { $bondHeading.x } elseif ($investment) { $investment.x } else { $width * 0.40 }
  $lineupY = if ($lineup) { $lineup.y } elseif ($bondHeading) { $bondHeading.y + $height * 0.14 } else { $height * 0.40 }
  $regions = @()

  # 1) 顶部生命值与赛后职级栏：哪怕整图漏读「小队生命值」，也能靠首领/羁绊/阵容上沿定位
  $headerAnchor = $boxes | Where-Object {
    $_.x -ge ($lineupX - $width * 0.05) -and $_.y -lt $lineupY -and
    $_.text -match '小[队隊]生命[值直位]?|小[队隊]生[命合俞][值直位]?|SquadHP|生命[值直位]|首[领領]|Boss|\d-\d|(?:[财財]富)?造物主\d|[资資]本帝王\d|AmethystGold\d'
  } | Sort-Object y | Select-Object -First 1
  $header = if ($headerAnchor) {
    Safe-Rectangle ($lineupX - $width * 0.03) ($headerAnchor.y - $headerAnchor.height * 0.9) ($width * 0.95) ($headerAnchor.y + $headerAnchor.height * 2.0) $width $height
  } elseif ($bondHeading -or $lineup) {
    $hBot = if ($bondHeading) { $bondHeading.y - $height * 0.01 } else { $lineupY - $height * 0.08 }
    Safe-Rectangle ($lineupX - $width * 0.03) ($height * 0.06) ($width * 0.95) $hBot $width $height
  } else { $null }

  if ($header) {
    $hFactor = [Math]::Max(1.0, [Math]::Min(2.5, [Windows.Media.Ocr.OcrEngine]::MaxImageDimension / [double][Math]::Max($header.Width, $header.Height)))
    foreach ($threshold in @(-1, 155)) {
      $crop = [CurrencyOcrImageTools]::CropMaxRgb($source, $header, $hFactor, $threshold)
      try {
        $recognized = Recognize-Drawing $crop $recognizer
        $regions += @{ kind = 'header'; variant = ('header-' + $threshold); lines = @(Result-Lines $recognized $header.X $header.Y $hFactor) }
      } finally { $crop.Dispose() }
    }
    $neutralCrop = [CurrencyOcrImageTools]::CropNeutral($source, $header, $hFactor, 135, 60)
    try {
      $recognized = Recognize-Drawing $neutralCrop $recognizer
      $regions += @{ kind = 'header'; variant = 'header-neutral'; lines = @(Result-Lines $recognized $header.X $header.Y $hFactor) }
    } finally { $neutralCrop.Dispose() }
  }

  # 2) 左侧大评级区域（不要求标题与模式必须同时被全图 OCR 读到）
  if (-not $mode -and $title) {
    $mode = $boxes | Where-Object { $_.x -lt $lineupX -and $_.y -gt ($title.y + $title.height) -and $_.text -match '(?:造物主|帝王|投资大师|紫金|AmethystGold|WealthCreator)\d' } | Sort-Object y | Select-Object -First 1
  }
  $rLeft = if ($mode) { $mode.x - $width * 0.02 } elseif ($title) { $title.x - $width * 0.08 } else { $width * 0.10 }
  $rTop = if ($title) { $title.y + $title.height + $height * 0.005 } else { $height * 0.20 }
  $rRight = $lineupX - $width * 0.01
  $rBottom = if ($mode) { $mode.y - $height * 0.015 } else { $height * 0.56 }
  $rating = Safe-Rectangle $rLeft $rTop $rRight $rBottom $width $height
  if ($rating) {
    $english = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage((New-Object Windows.Globalization.Language('en-US')))
    if (-not $english) { $english = $recognizer }
    # 将评级区缩放到 ~190px 高（字母约 80px 高），避免 3x 放大到 350px 导致 WinRT OCR 漏识
    $rScale = [Math]::Max(0.5, [Math]::Min(1.5, 190.0 / [double][Math]::Max(1, $rating.Height)))
    foreach ($threshold in @(165, 195)) {
      $crop = [CurrencyOcrImageTools]::CropMaxRgb($source, $rating, $rScale, $threshold)
      try {
        $recognized = Recognize-Drawing $crop $english
        $regions += @{ kind = 'rating'; variant = ('maxrgb-' + $threshold); lines = @(Result-Lines $recognized $rating.X $rating.Y $rScale) }
      } finally { $crop.Dispose() }
    }
    foreach ($threshold in @(155, 185, 205)) {
      $context = [CurrencyOcrImageTools]::RatingGlyphContext($source, $rating, $threshold)
      if (-not $context) { continue }
      try {
        $recognized = Recognize-Drawing $context.Image $english
        $factor = 48.0 / [double]$context.Bounds.Height
        $real = @()
        foreach ($recognizedLine in $recognized.Lines) {
          foreach ($word in $recognizedLine.Words) {
            if (($word.BoundingRect.X + $word.BoundingRect.Width / 2) -lt ($context.GlyphStartX - 16) -or $word.Text -notmatch '^(SSS|SS|S|A|B|C|D)$') { continue }
            $mapped = @{
              text = $word.Text
              x = $context.Bounds.X + ($word.BoundingRect.X - $context.GlyphStartX) / $factor
              y = $context.Bounds.Y + ($word.BoundingRect.Y - 21) / $factor
              width = $word.BoundingRect.Width / $factor
              height = $word.BoundingRect.Height / $factor
            }
            $real += @{ text = $word.Text; words = @($mapped) }
          }
        }
        $regions += @{ kind = 'rating'; variant = ('glyph-' + $threshold); lines = $real }
      } finally { $context.Image.Dispose() }
    }
  }

  if ($bondHeading -and $bondHeading.y -lt $lineupY) {
    $bond = Safe-Rectangle ($bondHeading.x - $width * 0.005) ($bondHeading.y + $bondHeading.height) ($width * 0.93) ($lineupY - $height * 0.008) $width $height
    if ($bond) {
      $crop = [CurrencyOcrImageTools]::CropMaxRgb($source, $bond, 2.0, -1)
      try {
        $recognized = Recognize-Drawing $crop $recognizer
        $regions += @{ kind = 'bonds'; variant = 'upscaled'; lines = @(Result-Lines $recognized $bond.X $bond.Y 2.0) }
      } finally { $crop.Dispose() }
    }
  }
  return $regions
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.ExifOrientationMode, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.ColorManagementMode, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.PixelDataProvider, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
  $script:asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  if (-not $script:asTask) { throw 'Windows Runtime asynchronous bridge is unavailable.' }
  function Await-Result($operation, [Type]$type) {
    $task = $script:asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    $task.Wait()
    return $task.Result
  }

  $language = New-Object Windows.Globalization.Language($LanguageTag)
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
  $warnings = @()
  if (-not $engine) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if (-not $engine) { throw 'No installed Windows OCR recognizer is available.' }
    $warnings += '系统中文 OCR 不可用，已使用其他已安装语言识别，请重点核对中文字段。'
  }

  $stage = 'image'
  $fullPath = [IO.Path]::GetFullPath($ImagePath)
  if (-not [IO.File]::Exists($fullPath)) { throw 'The selected screenshot no longer exists.' }
  # 从调用者指定的本地文件创建只读流，不请求 Windows 文件代理枚举或授权其他位置。
  $fileStream = [IO.File]::OpenRead($fullPath)
  $stream = $null
  try {
    $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($fileStream)
    $decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $originalWidth = [int]$decoder.PixelWidth
    $originalHeight = [int]$decoder.PixelHeight
    $limit = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    $scale = [Math]::Min(1.0, $limit / [double][Math]::Max($originalWidth, $originalHeight))
    $transform = New-Object Windows.Graphics.Imaging.BitmapTransform
    $transform.ScaledWidth = [uint32][Math]::Max(1, [Math]::Floor($originalWidth * $scale))
    $transform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($originalHeight * $scale))
    $bitmapOperation = $decoder.GetSoftwareBitmapAsync(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore,
      $transform,
      [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
      [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)
    $bitmap = Await-Result $bitmapOperation ([Windows.Graphics.Imaging.SoftwareBitmap])
    try {
      $stage = 'recognize'
      $result = Await-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
      $lines = @(Result-Lines $result)
      $baseLines = $lines
      $text = $result.Text
      $anchorScore = Page-AnchorScore $text

      # 准备原图 Drawing.Bitmap（供整图对比度补扫与局部区域增强复用）
      $source = $null
      if ($bitmap.PixelWidth * $bitmap.PixelHeight -le 20000000) {
        Install-ImageTools
        $pixelOperation = $decoder.GetPixelDataAsync(
          [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
          [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore,
          $transform,
          [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
          [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)
        $provider = Await-Result $pixelOperation ([Windows.Graphics.Imaging.PixelDataProvider])
        $source = [CurrencyOcrImageTools]::FromBgra($provider.DetachPixelData(), $bitmap.PixelWidth, $bitmap.PixelHeight)
      }
      try {
        # 即时结算的半透明浮层与蓝色文字常在原图漏字：按常见尺度与 maxRGB 对比度补扫，只补漏掉的锚点
        if ($anchorScore -lt 5 -and $text -notmatch '最\s*新\s*通\s*[关關]\s*[战戰]\s*[绩績]') {
          foreach ($targetWidth in @(1280, 1920)) {
            if ([Math]::Abs($targetWidth - $bitmap.PixelWidth) -lt 30) { continue }
            $retryScale = $targetWidth / [double]$originalWidth
            if ($originalHeight * $retryScale -gt $limit) { continue }
            $retryTransform = New-Object Windows.Graphics.Imaging.BitmapTransform
            $retryTransform.ScaledWidth = [uint32]$targetWidth
            $retryTransform.ScaledHeight = [uint32][Math]::Max(1, [Math]::Floor($originalHeight * $retryScale))
            $retryOperation = $decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore,
              $retryTransform, [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation, [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)
            $retryBitmap = Await-Result $retryOperation ([Windows.Graphics.Imaging.SoftwareBitmap])
            try {
              $retryResult = Await-Result ($engine.RecognizeAsync($retryBitmap)) ([Windows.Media.Ocr.OcrResult])
              $retryLines = @(Result-Lines $retryResult 0 0 ($retryBitmap.PixelWidth / [double]$bitmap.PixelWidth))
              $retryScore = Page-AnchorScore $retryResult.Text
              if ($retryScore -gt $anchorScore) {
                $lines = Merge-MissingAnchorLines $retryLines $lines
                $text = ($lines | ForEach-Object { $_.text }) -join "`n"
                $anchorScore = Page-AnchorScore $text
              } else {
                $lines = Merge-MissingAnchorLines $lines $retryLines
                $text = ($lines | ForEach-Object { $_.text }) -join "`n"
                $anchorScore = Page-AnchorScore $text
              }
            } finally { $retryBitmap.Dispose() }
            if ($anchorScore -ge 5) { break }
          }
          if ($anchorScore -lt 5 -and $source) {
            $fullRect = New-Object Drawing.Rectangle(0, 0, $bitmap.PixelWidth, $bitmap.PixelHeight)
            $contrastFactor = [Math]::Min(1.5, 1920.0 / [double][Math]::Max(1, $bitmap.PixelWidth))
            $contrastBitmap = [CurrencyOcrImageTools]::CropMaxRgb($source, $fullRect, $contrastFactor, 132)
            try {
              $contrastResult = Recognize-Drawing $contrastBitmap $engine
              $contrastLines = @(Result-Lines $contrastResult 0 0 $contrastFactor)
              $contrastScore = Page-AnchorScore $contrastResult.Text
              if ($contrastScore -gt $anchorScore) {
                $lines = Merge-MissingAnchorLines $contrastLines $lines
              } else {
                $lines = Merge-MissingAnchorLines $lines $contrastLines
              }
              $text = ($lines | ForEach-Object { $_.text }) -join "`n"
            } finally { $contrastBitmap.Dispose() }
          }
        }
        $regions = @()
        if ($source) {
          try { $regions = @(Read-ExtraRegions $source $bitmap.PixelWidth $bitmap.PixelHeight $lines $engine) }
          catch { $warnings += '部分区域增强识别未完成，已保留整图文字，请按原图核对空白字段。' }
        }
      } finally { if ($source) { $source.Dispose() } }

      $totalClock.Stop()
      Write-Result @{
        ok = $true
        width = $bitmap.PixelWidth
        height = $bitmap.PixelHeight
        language = $engine.RecognizerLanguage.LanguageTag
        text = $text
        lines = $lines
        warnings = $warnings
        regions = $regions
        milliseconds = $totalClock.ElapsedMilliseconds
      }
    } finally { if ($bitmap) { $bitmap.Dispose() } }
  } finally {
    if ($stream) { $stream.Dispose() }
    $fileStream.Dispose()
  }
} catch {
  # 只传阶段与简短诊断，调用方会保留原图和草稿供手动填写。
  Write-Result @{ ok = $false; stage = $stage; error = $_.Exception.Message }
  exit 1
}
